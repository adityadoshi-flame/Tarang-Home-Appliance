import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import { getSupabaseClient } from '../lib/supabaseClient';
import type { InboundEmailRow } from '../lib/pipeline';
import type { RoutingConfigRow } from '../lib/phase1Check';
import type {
  CustomerRecord,
  OrderRecord,
  ProductRecord,
  ServiceVisitRecord,
} from '../lib/policyEngine';
import { computeCaseSla, type TicketRecord } from '../lib/workbenchRules';
import {
  detectEmergingPatterns,
  type DetectedPattern,
  type PatternAlertRow,
} from '../lib/patternDetector';

interface ManagementViewProps {
  onOpenTicketInWorkbench: (ticketId: string) => void;
}

const HANDBOOK_STATUSES = [
  'New',
  'In progress',
  'Awaiting customer',
  'Escalated',
  'Resolved',
  'Closed',
] as const;

export function ManagementView({ onOpenTicketInWorkbench }: ManagementViewProps) {
  const [tickets, setTickets] = useState<TicketRecord[]>([]);
  const [emails, setEmails] = useState<InboundEmailRow[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [customers, setCustomers] = useState<CustomerRecord[]>([]);
  const [serviceVisits, setServiceVisits] = useState<ServiceVisitRecord[]>([]);
  const [routingConfig, setRoutingConfig] = useState<RoutingConfigRow | null>(null);
  const [storedAlerts, setStoredAlerts] = useState<PatternAlertRow[]>([]);

  const [clockMode, setClockMode] = useState<'simulated' | 'dataset_plus_2h' | 'live'>('dataset_plus_2h');
  const [customClockInput, setCustomClockInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [syncingAlerts, setSyncingAlerts] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadManagementData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sb = await getSupabaseClient();
      const [tktRes, emRes, ordRes, prodRes, custRes, visRes, rcRes, paRes] =
        await Promise.all([
          sb.from('tickets').select('*').order('received_at', { ascending: true }),
          sb.from('inbound_emails').select('*'),
          sb.from('orders').select('*'),
          sb.from('products').select('*'),
          sb.from('customers').select('*'),
          sb.from('service_visits').select('*'),
          sb.from('routing_config').select('*').eq('config_id', 'default').maybeSingle(),
          sb.from('pattern_alerts').select('*').order('created_at', { ascending: false }),
        ]);

      if (tktRes.error) throw new Error(tktRes.error.message);
      if (emRes.error) throw new Error(emRes.error.message);

      const loadedRc = (rcRes.data as RoutingConfigRow | null) ?? {
        config_id: 'default',
        auto_send_min_confidence: 0.85,
        agent_hold_min_confidence: 0.6,
        policy_date_basis: 'delivery_date',
        simulated_as_of: null,
        quality_watch_window_days: 14,
        quality_watch_threshold: 3,
      };

      setTickets((tktRes.data ?? []) as TicketRecord[]);
      setEmails((emRes.data ?? []) as InboundEmailRow[]);
      setOrders((ordRes.data ?? []) as OrderRecord[]);
      setProducts((prodRes.data ?? []) as ProductRecord[]);
      setCustomers((custRes.data ?? []) as CustomerRecord[]);
      setServiceVisits((visRes.data ?? []) as ServiceVisitRecord[]);
      setRoutingConfig(loadedRc);
      setStoredAlerts((paRes.data ?? []) as PatternAlertRow[]);

      if (loadedRc.simulated_as_of) {
        setClockMode('simulated');
        setCustomClockInput(loadedRc.simulated_as_of.slice(0, 16));
      } else {
        setClockMode('dataset_plus_2h');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Management View data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadManagementData();
  }, [loadManagementData]);

  const effectiveAsOfIso = useMemo(() => {
    if (clockMode === 'live') return new Date().toISOString();
    if (clockMode === 'simulated' && routingConfig?.simulated_as_of) {
      return routingConfig.simulated_as_of;
    }
    if (tickets.length === 0) return new Date().toISOString();
    const maxMs = tickets.reduce((m, t) => {
      const ms = new Date(t.received_at).getTime();
      return ms > m ? ms : m;
    }, 0);
    return new Date(maxMs + 2 * 3600 * 1000).toISOString();
  }, [clockMode, routingConfig?.simulated_as_of, tickets]);

  async function saveSimulatedClock(isoOrNull: string | null) {
    setError(null);
    setFeedback(null);
    try {
      const sb = await getSupabaseClient();
      const { data, error: updErr } = await sb
        .from('routing_config')
        .update({ simulated_as_of: isoOrNull, updated_at: new Date().toISOString() })
        .eq('config_id', 'default')
        .select('*')
        .single();
      if (updErr) throw new Error(updErr.message);
      setRoutingConfig(data as RoutingConfigRow);
      setClockMode(isoOrNull ? 'simulated' : 'dataset_plus_2h');
      setFeedback(
        isoOrNull
          ? `Saved simulated reference clock (${isoOrNull}) to routing_config.`
          : 'Cleared simulated clock (using latest email + 2h).'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update routing_config clock.');
    }
  }

  // Honest status counts across all inbound emails + tickets (Incident 6)
  const statusBreakdown = useMemo(() => {
    const newUnprocessedCount = emails.filter((e) => e.status === 'new').length;
    const map: Record<string, number> = {
      New: newUnprocessedCount,
      'In progress': 0,
      'Awaiting customer': 0,
      Escalated: 0,
      Resolved: 0,
      Closed: 0,
    };
    for (const t of tickets) {
      map[t.status] = (map[t.status] ?? 0) + 1;
    }
    const totalInbound = emails.length || tickets.length;
    const trulyResolved = map.Resolved + map.Closed;
    const repliesSent = tickets.filter((t) => t.reply_delivery_status === 'Sent').length;
    const sentButUnresolved = tickets.filter(
      (t) =>
        t.reply_delivery_status === 'Sent' &&
        t.status !== 'Resolved' &&
        t.status !== 'Closed'
    ).length;

    return {
      map,
      totalInbound,
      processedCount: tickets.length,
      trulyResolved,
      trueResolutionPct:
        tickets.length > 0 ? Math.round((trulyResolved / tickets.length) * 100) : 0,
      repliesSent,
      sentButUnresolved,
    };
  }, [emails, tickets]);

  // SLA risk analysis
  const slaAnalysis = useMemo(() => {
    const rows = tickets.map((t) => ({
      ticket: t,
      sla: computeCaseSla(t, effectiveAsOfIso),
    }));
    const breached = rows.filter((r) => r.sla.state === 'Breached');
    const atRisk = rows.filter((r) => r.sla.state === 'At_Risk');
    const priorityRisk = [...breached, ...atRisk].sort(
      (a, b) => a.sla.remainingHours - b.sla.remainingHours
    );
    return {
      breachedCount: breached.length,
      atRiskCount: atRisk.length,
      priorityRisk,
    };
  }, [tickets, effectiveAsOfIso]);

  // Live emerging patterns + Quality Watch (Clause 8.2 + Stage 3a)
  const detectedPatterns = useMemo(() => {
    if (!routingConfig) return [];
    return detectEmergingPatterns({
      tickets,
      orders,
      products,
      customers,
      serviceVisits,
      routingConfig,
      asOfIso: effectiveAsOfIso,
    });
  }, [tickets, orders, products, customers, serviceVisits, routingConfig, effectiveAsOfIso]);

  function findStoredMatch(p: DetectedPattern): PatternAlertRow | undefined {
    return storedAlerts.find(
      (s) =>
        s.alert_type === p.alert_type &&
        (s.product_sku ?? null) === (p.product_sku ?? null) &&
        (s.fault_category ?? null) === (p.fault_category ?? null) &&
        (s.manufacturing_batch ?? null) === (p.manufacturing_batch ?? null)
    );
  }

  async function handleSyncAlertsToSupabase() {
    if (detectedPatterns.length === 0) return;
    setSyncingAlerts(true);
    setError(null);
    setFeedback(null);
    try {
      const sb = await getSupabaseClient();
      const missing = detectedPatterns.filter((p) => !findStoredMatch(p));
      if (missing.length === 0) {
        setFeedback('All detected Quality Watch & anomaly patterns are already saved in pattern_alerts.');
        setSyncingAlerts(false);
        return;
      }

      const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const payload = missing.map((p) => ({
        alert_type: p.alert_type,
        product_sku: p.product_sku,
        product_name: p.product_name,
        fault_category: p.fault_category,
        ticket_count: p.ticket_count,
        window_days: p.window_days,
        sample_ticket_ids: p.sample_ticket_ids.filter((id) => uuidRe.test(id)),
        manufacturing_batch: p.manufacturing_batch,
        status: 'Open',
        summary: p.summary,
      }));

      const { data, error: insErr } = await sb.from('pattern_alerts').insert(payload).select('*');
      if (insErr) throw new Error(insErr.message);

      setStoredAlerts((prev) => [...((data ?? []) as PatternAlertRow[]), ...prev]);
      setFeedback(`Saved ${missing.length} new pattern alert(s) to Supabase pattern_alerts.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save pattern_alerts.');
    } finally {
      setSyncingAlerts(false);
    }
  }

  async function handleUpdateAlertStatus(alertId: string, nextStatus: string) {
    setError(null);
    try {
      const sb = await getSupabaseClient();
      const { data, error: updErr } = await sb
        .from('pattern_alerts')
        .update({ status: nextStatus })
        .eq('alert_id', alertId)
        .select('*')
        .single();
      if (updErr) throw new Error(updErr.message);
      setStoredAlerts((prev) =>
        prev.map((a) => (a.alert_id === alertId ? (data as PatternAlertRow) : a))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update alert status.');
    }
  }

  // Volume by Request Type
  const volumeByRequest = useMemo(() => {
    const map = new Map<
      string,
      { intent: string; count: number; openCount: number; sentCount: number; avgSentiment: number; sumSent: number }
    >();
    for (const t of tickets) {
      const intent = t.primary_request_type || 'unknown';
      const entry = map.get(intent) ?? {
        intent,
        count: 0,
        openCount: 0,
        sentCount: 0,
        avgSentiment: 0,
        sumSent: 0,
      };
      entry.count++;
      if (t.status !== 'Resolved' && t.status !== 'Closed') entry.openCount++;
      if (t.reply_delivery_status === 'Sent') entry.sentCount++;
      entry.sumSent += t.sentiment_score ?? 0;
      entry.avgSentiment = entry.sumSent / entry.count;
      map.set(intent, entry);
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [tickets]);

  // Volume by Product
  const volumeByProduct = useMemo(() => {
    const map = new Map<
      string,
      {
        sku: string;
        name: string;
        count: number;
        safetyOrLegal: number;
        openCount: number;
        sumSent: number;
      }
    >();
    for (const t of tickets) {
      const sku = t.product_sku || 'UNSPECIFIED';
      const name = t.product_name || (sku === 'UNSPECIFIED' ? 'General / No Product Specified' : sku);
      const entry = map.get(sku) ?? {
        sku,
        name,
        count: 0,
        safetyOrLegal: 0,
        openCount: 0,
        sumSent: 0,
      };
      entry.count++;
      if (t.safety_flag || (t.legal_reputational_flags?.length ?? 0) > 0) entry.safetyOrLegal++;
      if (t.status !== 'Resolved' && t.status !== 'Closed') entry.openCount++;
      entry.sumSent += t.sentiment_score ?? 0;
      map.set(sku, entry);
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [tickets]);

  // Sentiment Distribution & Daily Trend
  const sentimentStats = useMemo(() => {
    const labels = ['Positive', 'Neutral', 'Frustrated', 'Angry', 'Distressed'];
    const counts: Record<string, number> = {};
    for (const l of labels) counts[l] = 0;

    const byDay = new Map<string, { day: string; count: number; sum: number; negativeCount: number }>();
    let sum = 0;
    for (const t of tickets) {
      const lbl = t.sentiment_label || 'Neutral';
      counts[lbl] = (counts[lbl] ?? 0) + 1;
      const sc = t.sentiment_score ?? 0;
      sum += sc;
      const day = t.received_at.slice(0, 10);
      const d = byDay.get(day) ?? { day, count: 0, sum: 0, negativeCount: 0 };
      d.count++;
      d.sum += sc;
      if (sc < -0.2 || ['Frustrated', 'Angry', 'Distressed'].includes(lbl)) d.negativeCount++;
      byDay.set(day, d);
    }

    return {
      avgScore: tickets.length > 0 ? sum / tickets.length : 0,
      counts,
      labels,
      daily: Array.from(byDay.values()).sort((a, b) => a.day.localeCompare(b.day)),
    };
  }, [tickets]);

  const emailLookup = useMemo(() => {
    const map: Record<string, InboundEmailRow> = {};
    for (const e of emails) map[e.email_id] = e;
    return map;
  }, [emails]);

  return (
    <div className="space-y-6">
      {/* Header & Simulated Clock Control */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">
              Management View &amp; Emerging Pattern Detection (Capability 5)
            </h1>
            <p className="mt-1 text-xs text-slate-600">
              Honest case statuses (Clause 2.4), 4h/24h SLA risk, customer sentiment trends, and
              automated Clause 8.2 Quality Watch &amp; batch anomaly alerts.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Reference clock mode"
              value={clockMode}
              onChange={(e) => {
                const mode = e.target.value as 'simulated' | 'dataset_plus_2h' | 'live';
                setClockMode(mode);
                if (mode === 'dataset_plus_2h') {
                  void saveSimulatedClock(null);
                }
              }}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-800"
            >
              <option value="dataset_plus_2h">Clock: Latest Email + 2h</option>
              <option value="simulated">Clock: Custom Simulated Date</option>
              <option value="live">Clock: Live System Time</option>
            </select>

            {clockMode === 'simulated' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="datetime-local"
                  aria-label="Custom simulated date"
                  value={customClockInput}
                  onChange={(e) => setCustomClockInput(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!customClockInput) return;
                    void saveSimulatedClock(new Date(customClockInput).toISOString());
                  }}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                >
                  Save Clock
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => void loadManagementData()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-200 bg-white text-slate-800 rounded-lg hover:bg-slate-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Honest KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-6 pt-5 border-t border-slate-200">
          <div>
            <div className="text-xs text-slate-500">Processed / Inbound</div>
            <div className="mt-1 text-2xl font-semibold font-mono text-slate-900">
              {statusBreakdown.processedCount} / {statusBreakdown.totalInbound}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 font-mono">
              {statusBreakdown.map.New} still new
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500">True Resolution Rate (2.4)</div>
            <div className="mt-1 text-2xl font-semibold font-mono text-slate-900">
              {statusBreakdown.trueResolutionPct}%
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 font-mono">
              {statusBreakdown.trulyResolved} Resolved/Closed · {statusBreakdown.sentButUnresolved} Sent but open
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500">Replies Recorded Sent</div>
            <div className="mt-1 text-2xl font-semibold font-mono text-slate-900">
              {statusBreakdown.repliesSent}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 font-mono">
              Never equated to Resolved
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500">SLA Breached / At Risk</div>
            <div className="mt-1 text-2xl font-semibold font-mono text-red-700">
              {slaAnalysis.breachedCount}{' '}
              <span className="text-amber-700 text-base">/ {slaAnalysis.atRiskCount} risk</span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 font-mono">
              As of {effectiveAsOfIso.slice(0, 16).replace('T', ' ')}Z
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500">Pattern Alerts (8.2+)</div>
            <div className="mt-1 text-2xl font-semibold font-mono text-slate-900">
              {detectedPatterns.length}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 font-mono">
              {storedAlerts.filter((a) => a.status === 'Open').length} open in pattern_alerts
            </div>
          </div>
        </div>

        {/* Honest 6-Status Distribution */}
        <div className="pt-4 border-t border-slate-200 grid grid-cols-3 sm:grid-cols-6 gap-4 text-xs">
          {HANDBOOK_STATUSES.map((st) => (
            <div key={st} className="bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
              <div className="text-slate-500">{st}</div>
              <div className="mt-0.5 text-base font-semibold font-mono text-slate-900">
                {statusBreakdown.map[st] ?? 0}
              </div>
            </div>
          ))}
        </div>

        {error && (
          <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-800">
            {error}
          </div>
        )}
        {feedback && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-md text-xs text-emerald-800">
            {feedback}
          </div>
        )}
      </section>

      {/* Emerging Patterns & Quality Watch (Incident 5 + Stage 3a) */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-700" aria-hidden="true" />
              <span>Emerging Patterns &amp; Quality Watch (Handbook 8.2)</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              Automatically flags ≥{routingConfig?.quality_watch_threshold ?? 3} same-fault complaints within{' '}
              {routingConfig?.quality_watch_window_days ?? 14} days, manufacturing batch spikes, and
              emerging unrecognised product/service clusters.
            </p>
          </div>

          <button
            type="button"
            disabled={syncingAlerts || detectedPatterns.length === 0}
            onClick={() => void handleSyncAlertsToSupabase()}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            {syncingAlerts ? 'Saving...' : 'Sync Alerts to pattern_alerts'}
          </button>
        </div>

        {detectedPatterns.length === 0 ? (
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-600">
            No clusters of ≥{routingConfig?.quality_watch_threshold ?? 3} related faults detected yet across{' '}
            {tickets.length} processed ticket(s). Process more emails in Pipeline Runner (including Batch 2)
            to surface emerging product or batch defects.
          </div>
        ) : (
          <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
            {detectedPatterns.map((p) => {
              const saved = findStoredMatch(p);
              return (
                <div key={p.signature} className="p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`font-mono font-semibold ${
                          p.severity === 'Critical'
                            ? 'text-red-700'
                            : p.severity === 'High'
                            ? 'text-amber-700'
                            : 'text-slate-800'
                        }`}
                      >
                        {p.severity}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold text-slate-900">{p.title}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-500">Clause {p.clause_ref}</span>
                    </div>

                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-mono text-slate-700">
                        {p.ticket_count} cases
                      </span>
                      {saved ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-emerald-700">
                            Saved ({saved.status})
                          </span>
                          {saved.status === 'Open' && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleUpdateAlertStatus(saved.alert_id, 'Acknowledged')
                              }
                              className="px-2.5 py-1 text-[11px] font-medium border border-slate-300 bg-white text-slate-900 rounded hover:bg-slate-50"
                            >
                              Acknowledge (Notify Quality)
                            </button>
                          )}
                          {saved.status === 'Acknowledged' && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleUpdateAlertStatus(saved.alert_id, 'Resolved')
                              }
                              className="px-2.5 py-1 text-[11px] font-medium border border-slate-300 bg-white text-slate-900 rounded hover:bg-slate-50"
                            >
                              Mark Alert Resolved
                            </button>
                          )}
                        </>
                      ) : (
                        <span className="text-[11px] font-mono text-amber-700">Unsaved</span>
                      )}
                    </div>
                  </div>
                  <p className="text-xs text-slate-700">{p.summary}</p>
                  <div className="text-[11px] font-mono text-slate-500">
                    Emails: {p.email_ids.join(', ')} · Tickets: {p.sample_ticket_codes.join(', ')}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Volume Matrices: Request Type & Product */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50">
            <h2 className="text-sm font-semibold text-slate-900">Volume by Request Type</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2.5 px-4 font-medium">Request Type</th>
                  <th className="py-2.5 px-4 font-medium text-right">Cases</th>
                  <th className="py-2.5 px-4 font-medium text-right">Open</th>
                  <th className="py-2.5 px-4 font-medium text-right">Avg Sentiment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {volumeByRequest.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-6 px-4 text-center text-slate-500">
                      No processed tickets yet.
                    </td>
                  </tr>
                ) : (
                  volumeByRequest.map((row) => (
                    <tr key={row.intent} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-mono text-slate-900">{row.intent}</td>
                      <td className="py-2.5 px-4 font-mono text-right text-slate-900">{row.count}</td>
                      <td className="py-2.5 px-4 font-mono text-right text-slate-700">{row.openCount}</td>
                      <td
                        className={`py-2.5 px-4 font-mono text-right ${
                          row.avgSentiment < -0.25 ? 'text-red-700' : 'text-slate-700'
                        }`}
                      >
                        {row.avgSentiment.toFixed(2)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50">
            <h2 className="text-sm font-semibold text-slate-900">Volume by Product</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2.5 px-4 font-medium">Product</th>
                  <th className="py-2.5 px-4 font-medium text-right">Cases</th>
                  <th className="py-2.5 px-4 font-medium text-right">Safety/Legal</th>
                  <th className="py-2.5 px-4 font-medium text-right">Avg Sentiment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {volumeByProduct.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-6 px-4 text-center text-slate-500">
                      No processed tickets yet.
                    </td>
                  </tr>
                ) : (
                  volumeByProduct.map((row) => (
                    <tr key={row.sku} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-slate-900">{row.name}</div>
                        <div className="text-[11px] font-mono text-slate-500">{row.sku}</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-right text-slate-900">{row.count}</td>
                      <td className="py-2.5 px-4 font-mono text-right text-red-700">
                        {row.safetyOrLegal}
                      </td>
                      <td
                        className={`py-2.5 px-4 font-mono text-right ${
                          (row.sumSent / row.count) < -0.25 ? 'text-red-700' : 'text-slate-700'
                        }`}
                      >
                        {(row.sumSent / row.count).toFixed(2)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Customer Sentiment Trends */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-slate-600" aria-hidden="true" />
            <span>Customer Sentiment Distribution &amp; Daily Trend</span>
          </h2>
          <span className="text-xs font-mono text-slate-600">
            Frustrated/Angry/Distressed:{' '}
            {tickets.length > 0
              ? Math.round(
                  (((sentimentStats.counts.Frustrated ?? 0) +
                    (sentimentStats.counts.Angry ?? 0) +
                    (sentimentStats.counts.Distressed ?? 0)) /
                    tickets.length) *
                    100
                )
              : 0}
            % · Avg score: {sentimentStats.avgScore.toFixed(2)}
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="space-y-2.5">
            {sentimentStats.labels.map((lbl) => {
              const count = sentimentStats.counts[lbl] ?? 0;
              const pct = tickets.length > 0 ? Math.round((count / tickets.length) * 100) : 0;
              return (
                <div key={lbl} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-700">{lbl}</span>
                    <span className="font-mono text-slate-900">
                      {count} ({pct}%)
                    </span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded overflow-hidden">
                    <div
                      className={`h-full ${
                        lbl === 'Positive'
                          ? 'bg-emerald-600'
                          : lbl === 'Neutral'
                          ? 'bg-slate-400'
                          : lbl === 'Frustrated'
                          ? 'bg-amber-500'
                          : 'bg-red-600'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 px-3 font-medium">Date</th>
                  <th className="py-2 px-3 font-medium text-right">Emails</th>
                  <th className="py-2 px-3 font-medium text-right">Negative</th>
                  <th className="py-2 px-3 font-medium text-right">Avg Sentiment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {sentimentStats.daily.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-4 px-3 text-center text-slate-500">
                      No daily data yet.
                    </td>
                  </tr>
                ) : (
                  sentimentStats.daily.map((d) => (
                    <tr key={d.day}>
                      <td className="py-2 px-3 font-mono text-slate-900">{d.day}</td>
                      <td className="py-2 px-3 font-mono text-right text-slate-900">{d.count}</td>
                      <td className="py-2 px-3 font-mono text-right text-amber-700">
                        {d.negativeCount}
                      </td>
                      <td className="py-2 px-3 font-mono text-right text-slate-700">
                        {(d.sum / d.count).toFixed(2)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Cases At Risk of Missing SLA Target */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Clock className="w-4 h-4 text-red-700" aria-hidden="true" />
            <span>Cases Breached or At Risk of Missing Response Target</span>
          </h2>
          <span className="text-xs font-mono text-slate-500">
            {slaAnalysis.priorityRisk.length} unresponded case(s) flagged
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2.5 px-4 font-medium">Case</th>
                <th className="py-2.5 px-4 font-medium">Subject &amp; Customer</th>
                <th className="py-2.5 px-4 font-medium">Owner / Route</th>
                <th className="py-2.5 px-4 font-medium text-right">Target</th>
                <th className="py-2.5 px-4 font-medium text-right">SLA Status</th>
                <th className="py-2.5 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {slaAnalysis.priorityRisk.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 px-4 text-center text-emerald-700">
                    <span className="inline-flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                      <span>All processed tickets are within SLA or already responded.</span>
                    </span>
                  </td>
                </tr>
              ) : (
                slaAnalysis.priorityRisk.slice(0, 25).map(({ ticket, sla }) => {
                  const em = emailLookup[ticket.email_id];
                  return (
                    <tr key={ticket.ticket_id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-mono text-slate-900 whitespace-nowrap">
                        {ticket.email_id} · {ticket.ticket_code}
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-slate-900 truncate max-w-xs">
                          {em?.subject || ticket.primary_request_type}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {em?.from_name} · {ticket.status}
                        </div>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="text-slate-900">{ticket.handled_by || '—'}</div>
                        <div className="text-[11px] font-mono text-slate-500">{ticket.route}</div>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-right text-slate-700">
                        {sla.targetHours}h
                      </td>
                      <td className="py-2.5 px-4 font-mono text-right whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 font-medium ${
                            sla.state === 'Breached' ? 'text-red-700' : 'text-amber-700'
                          }`}
                        >
                          <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>{sla.label}</span>
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onOpenTicketInWorkbench(ticket.ticket_id)}
                          className="px-2.5 py-1 text-[11px] font-medium border border-slate-300 bg-white text-slate-900 rounded hover:bg-slate-100"
                        >
                          Open in Workbench
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
