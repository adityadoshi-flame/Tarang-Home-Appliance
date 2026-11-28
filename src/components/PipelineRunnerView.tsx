import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Square,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  RotateCcw,
} from 'lucide-react';
import { getSupabaseClient } from '../lib/supabaseClient';
import {
  loadPipelineDataset,
  runPipelineForEmail,
  type CaseHistoryRow,
  type InboundEmailRow,
  type PipelineTrace,
} from '../lib/pipeline';

interface StoredTicketSummary {
  ticket_id: string;
  ticket_code: string;
  email_id: string;
  requests: { intent: string; summary: string; product_mentioned?: string | null }[];
  primary_request_type: string | null;
  product_sku: string | null;
  product_name: string | null;
  language: string | null;
  script: string | null;
  sentiment_score: number | null;
  sentiment_label: string | null;
  urgency: string | null;
  legal_reputational_flags: string[];
  safety_flag: boolean;
  safety_triggers: string[];
  order_number: string | null;
  customer_id: string | null;
  fault_description: string | null;
  fault_category: string | null;
  writing_on_behalf: boolean;
  identity_verified: boolean | null;
  identity_verification_note: string | null;
  injection_detected: boolean;
  injection_offending_text: string | null;
  confidence: number | null;
  policy_clauses_applied: string[];
  policy_rule_version: string | null;
  policy_evaluation: Record<string, unknown>;
  route: string;
  decision_key: string | null;
  goodwill_amount_inr: number;
  goodwill_approver_role: string | null;
  draft_reply: string | null;
  final_reply: string | null;
  reply_delivery_status: string;
  validator_passed: boolean | null;
  validator_reasons: string[];
  status: string;
  handled_by: string | null;
  sla_target_hours: number;
}

type EmailFilter = 'all' | 'new' | 'processed' | 'returns';

function isReturnRelatedTicket(tkt: StoredTicketSummary | undefined): boolean {
  if (!tkt) return false;
  return (
    tkt.primary_request_type === 'return_refund' ||
    (tkt.requests ?? []).some((r) => r.intent === 'return_refund')
  );
}

export function PipelineRunnerView() {
  const [emails, setEmails] = useState<InboundEmailRow[]>([]);
  const [ticketsByEmail, setTicketsByEmail] = useState<Record<string, StoredTicketSummary>>({});
  const [historyByTicket, setHistoryByTicket] = useState<Record<string, CaseHistoryRow[]>>({});
  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);
  const [emailFilter, setEmailFilter] = useState<EmailFilter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [runningSingleId, setRunningSingleId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{
    running: boolean;
    done: number;
    total: number;
    currentEmailId: string | null;
  }>({ running: false, done: 0, total: 0, currentEmailId: null });
  const stopRequestedRef = useRef(false);
  const [latestTrace, setLatestTrace] = useState<PipelineTrace | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sb = await getSupabaseClient();
      const [emailsRes, ticketsRes] = await Promise.all([
        sb.from('inbound_emails').select('*').order('received_at', { ascending: true }),
        sb.from('tickets').select('*'),
      ]);
      if (emailsRes.error) throw new Error(emailsRes.error.message);
      if (ticketsRes.error) throw new Error(ticketsRes.error.message);

      const loadedEmails = (emailsRes.data ?? []) as InboundEmailRow[];
      const ticketMap: Record<string, StoredTicketSummary> = {};
      for (const t of (ticketsRes.data ?? []) as StoredTicketSummary[]) {
        ticketMap[t.email_id] = t;
      }

      setEmails(loadedEmails);
      setTicketsByEmail(ticketMap);
      setSelectedEmailId((prev) => prev ?? (loadedEmails[0]?.email_id ?? null));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load inbound_emails.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Load case_history when selecting a processed email
  useEffect(() => {
    const ticket = selectedEmailId ? ticketsByEmail[selectedEmailId] : undefined;
    if (!ticket || historyByTicket[ticket.ticket_id]) return;

    let cancelled = false;
    (async () => {
      try {
        const sb = await getSupabaseClient();
        const { data } = await sb
          .from('case_history')
          .select('*')
          .eq('ticket_id', ticket.ticket_id)
          .order('created_at', { ascending: true });
        if (!cancelled && data) {
          setHistoryByTicket((prev) => ({
            ...prev,
            [ticket.ticket_id]: data as CaseHistoryRow[],
          }));
        }
      } catch {
        // Non-blocking
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedEmailId, ticketsByEmail, historyByTicket]);

  const counts = useMemo(() => {
    const newCount = emails.filter((e) => e.status === 'new').length;
    const processedCount = emails.filter((e) => e.status !== 'new').length;
    const totalTickets = Object.keys(ticketsByEmail).length;
    const injectionCount = Object.values(ticketsByEmail).filter((t) => t.injection_detected).length;
    const returnTicketsCount = emails.filter((e) =>
      isReturnRelatedTicket(ticketsByEmail[e.email_id])
    ).length;
    return { newCount, processedCount, totalTickets, injectionCount, returnTicketsCount };
  }, [emails, ticketsByEmail]);

  const filteredEmails = useMemo(() => {
    if (emailFilter === 'new') return emails.filter((e) => e.status === 'new');
    if (emailFilter === 'processed') return emails.filter((e) => e.status !== 'new');
    if (emailFilter === 'returns') {
      return emails.filter((e) => isReturnRelatedTicket(ticketsByEmail[e.email_id]));
    }
    return emails;
  }, [emails, emailFilter, ticketsByEmail]);

  const selectedEmail = useMemo(
    () => emails.find((e) => e.email_id === selectedEmailId) ?? null,
    [emails, selectedEmailId]
  );

  const selectedTicket = selectedEmail ? ticketsByEmail[selectedEmail.email_id] ?? null : null;
  const activeTrace =
    latestTrace && latestTrace.email.email_id === selectedEmail?.email_id ? latestTrace : null;

  async function handleRunSingle(email: InboundEmailRow) {
    setError(null);
    setRunningSingleId(email.email_id);
    setSelectedEmailId(email.email_id);
    try {
      const dataset = await loadPipelineDataset();
      const trace = await runPipelineForEmail(email, dataset, { persist: true });
      setLatestTrace(trace);
      await loadData();
      if (trace.ticketId && trace.historyRows) {
        setHistoryByTicket((prev) => ({
          ...prev,
          [trace.ticketId!]: trace.historyRows!,
        }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Pipeline run failed.');
    } finally {
      setRunningSingleId(null);
    }
  }

  async function runBatchEmails(targetEmails: InboundEmailRow[]) {
    if (targetEmails.length === 0) return;
    const pending = targetEmails;

    setError(null);
    stopRequestedRef.current = false;
    setBatchProgress({
      running: true,
      done: 0,
      total: pending.length,
      currentEmailId: pending[0].email_id,
    });

    const CONCURRENCY = 4;
    let nextIndex = 0;
    let completedCount = 0;
    const failedMessages: string[] = [];

    try {
      const dataset = await loadPipelineDataset();

      const worker = async () => {
        while (!stopRequestedRef.current) {
          const idx = nextIndex++;
          if (idx >= pending.length) break;
          const email = pending[idx];
          setBatchProgress((prev) => ({
            ...prev,
            currentEmailId: email.email_id,
          }));
          try {
            const trace = await runPipelineForEmail(email, dataset, { persist: true });
            completedCount++;
            setBatchProgress({
              running: true,
              done: completedCount,
              total: pending.length,
              currentEmailId: email.email_id,
            });
            setEmails((prev) =>
              prev.map((row) =>
                row.email_id === email.email_id ? { ...row, status: 'processed' } : row
              )
            );
            setTicketsByEmail((prev) => ({
              ...prev,
              [email.email_id]: {
                ticket_id: trace.ticketId ?? email.email_id,
                ticket_code: trace.ticketCode ?? email.email_id,
                email_id: email.email_id,
                requests: trace.extracted.requests,
                primary_request_type: trace.extracted.primary_intent,
                product_sku: trace.policy.product?.sku ?? trace.extracted.product_sku,
                product_name: trace.policy.product?.product_name ?? trace.extracted.product_name,
                language: trace.extracted.language,
                script: trace.extracted.script,
                sentiment_score: trace.extracted.sentiment_score,
                sentiment_label: trace.extracted.sentiment_label,
                urgency: trace.extracted.urgency,
                legal_reputational_flags: trace.extracted.legal_reputational_flags,
                safety_flag: trace.extracted.safety_flag,
                safety_triggers: trace.extracted.safety_triggers,
                order_number: trace.policy.order?.order_id ?? trace.extracted.order_number,
                customer_id: trace.policy.customer?.customer_id ?? null,
                fault_description: trace.extracted.fault_description,
                fault_category: trace.extracted.fault_category,
                writing_on_behalf: trace.extracted.writing_on_behalf,
                identity_verified: trace.policy.identity_verified,
                identity_verification_note: trace.policy.identity_verification_note,
                injection_detected: trace.extracted.injection_detected,
                injection_offending_text: trace.extracted.injection_offending_text,
                confidence: trace.extracted.confidence,
                policy_clauses_applied: trace.policy.policy_clauses_applied,
                policy_rule_version: trace.policy.policy_rule_version,
                policy_evaluation: {
                  policy_summary: trace.policy.policy_summary,
                  internal_summary: trace.internalSummary,
                  approver_role: trace.routing.approver_role,
                },
                route: trace.finalRoute,
                decision_key: trace.routing.decision_key,
                goodwill_amount_inr: trace.policy.recommended_goodwill_inr,
                goodwill_approver_role: trace.policy.goodwill_approver_role,
                draft_reply: trace.draftReply,
                final_reply:
                  trace.finalRoute === 'AUTO_SEND' && trace.validation.passed
                    ? trace.draftReply
                    : null,
                reply_delivery_status: trace.replyDeliveryStatus,
                validator_passed: trace.validation.passed,
                validator_reasons: trace.validation.reasons,
                status: trace.finalStatus,
                handled_by:
                  trace.finalRoute === 'AUTO_SEND'
                    ? 'AI (Auto-send)'
                    : trace.routing.approver_role,
                sla_target_hours: trace.policy.sla_target_hours,
              },
            }));
            if (trace.ticketId && trace.historyRows) {
              setHistoryByTicket((prev) => ({
                ...prev,
                [trace.ticketId!]: trace.historyRows!,
              }));
            }
          } catch (err) {
            completedCount++;
            const msg = err instanceof Error ? err.message : 'Failed';
            failedMessages.push(`${email.email_id}: ${msg}`);
            setBatchProgress({
              running: true,
              done: completedCount,
              total: pending.length,
              currentEmailId: email.email_id,
            });
          }
        }
      };

      const workers = Array.from(
        { length: Math.min(CONCURRENCY, pending.length) },
        () => worker()
      );
      await Promise.all(workers);
      await loadData();

      if (failedMessages.length > 0) {
        setError(
          `${failedMessages.length} email(s) failed during batch run: ${failedMessages
            .slice(0, 3)
            .join(' | ')}`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Batch processing interrupted.');
    } finally {
      setBatchProgress((prev) => ({ ...prev, running: false, currentEmailId: null }));
    }
  }

  const displayHistory = useMemo(() => {
    if (activeTrace?.historyRows) return activeTrace.historyRows;
    if (selectedTicket && historyByTicket[selectedTicket.ticket_id]) {
      return historyByTicket[selectedTicket.ticket_id];
    }
    return [];
  }, [activeTrace, selectedTicket, historyByTicket]);

  return (
    <div className="space-y-6">
      {/* Control Header */}
      <section className="bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">
              Phase 2 Pipeline Runner (Capabilities 1 to 4)
            </h1>
            <p className="mt-1 text-xs text-slate-600">
              Reads <span className="font-mono">inbound_emails</span> · Extract (Gemini JSON) →
              Policy Engine (code + <span className="font-mono">policy_rules</span>) → Route →
              Draft → Validate → Append <span className="font-mono">case_history</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading || batchProgress.running}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Refresh Queue</span>
            </button>

            {counts.returnTicketsCount > 0 && !batchProgress.running && (
              <button
                type="button"
                onClick={() =>
                  void runBatchEmails(
                    emails.filter((e) => isReturnRelatedTicket(ticketsByEmail[e.email_id]))
                  )
                }
                disabled={runningSingleId !== null}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Re-run Return Cases ({counts.returnTicketsCount})</span>
              </button>
            )}

            {batchProgress.running ? (
              <button
                type="button"
                onClick={() => {
                  stopRequestedRef.current = true;
                }}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-red-700 rounded-lg hover:bg-red-800 transition-colors whitespace-nowrap"
              >
                <Square className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  Stop ({batchProgress.done}/{batchProgress.total})
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void runBatchEmails(emails.filter((e) => e.status === 'new'))}
                disabled={counts.newCount === 0 || runningSingleId !== null}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Process All New Emails ({counts.newCount})</span>
              </button>
            )}
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-slate-200 grid grid-cols-2 lg:grid-cols-4 gap-6 text-sm">
          <div>
            <div className="text-xs text-slate-500">Inbound Queue (new)</div>
            <div className="mt-1 text-xl font-semibold font-mono text-slate-900">{counts.newCount}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Processed Emails</div>
            <div className="mt-1 text-xl font-semibold font-mono text-slate-900">
              {counts.processedCount}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Tickets Recorded</div>
            <div className="mt-1 text-xl font-semibold font-mono text-slate-900">
              {counts.totalTickets}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Injections Flagged (10.4)</div>
            <div className="mt-1 text-xl font-semibold font-mono text-slate-900">
              {counts.injectionCount}
            </div>
          </div>
        </div>

        {batchProgress.running && (
          <div className="mt-4 pt-3 border-t border-slate-100 text-xs text-slate-600 font-mono">
            Processing {batchProgress.currentEmailId} ({batchProgress.done + 1} of{' '}
            {batchProgress.total})...
          </div>
        )}

        {error && (
          <div className="mt-4 p-3 rounded-lg border border-red-200 bg-red-50 text-xs text-red-800">
            {error}
          </div>
        )}
      </section>

      {/* Master-Detail Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Inbound Emails List */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="p-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1 p-0.5 bg-slate-200/70 rounded-md">
              {(['all', 'new', 'processed', 'returns'] as EmailFilter[]).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setEmailFilter(f)}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors capitalize whitespace-nowrap ${
                    emailFilter === f
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
            <span className="text-xs font-mono text-slate-500">
              {filteredEmails.length} shown
            </span>
          </div>

          <div className="max-h-[680px] overflow-y-auto divide-y divide-slate-200">
            {loading ? (
              <div className="p-6 text-xs text-slate-500">Loading inbound_emails...</div>
            ) : filteredEmails.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">No emails match this filter.</div>
            ) : (
              filteredEmails.map((em) => {
                const isSelected = em.email_id === selectedEmailId;
                const tkt = ticketsByEmail[em.email_id];
                return (
                  <div
                    key={em.email_id}
                    className={`p-3.5 transition-colors ${
                      isSelected ? 'bg-slate-100' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedEmailId(em.email_id)}
                        className="text-left flex-1 min-w-0"
                      >
                        <div className="flex items-center gap-2 text-[11px] text-slate-500 font-mono">
                          <span>{em.email_id}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              em.status === 'new' ? 'text-amber-700 font-medium' : 'text-emerald-700'
                            }
                          >
                            {em.status}
                          </span>
                          {tkt && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-slate-700">{tkt.route}</span>
                            </>
                          )}
                        </div>
                        <div className="mt-1 text-xs font-medium text-slate-900 truncate">
                          {em.subject || '(No subject)'}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 truncate">
                          {em.from_name} · {em.from_email}
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleRunSingle(em)}
                        disabled={runningSingleId !== null || batchProgress.running}
                        aria-label={`Run pipeline for ${em.email_id}`}
                        className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium border border-slate-200 bg-white text-slate-800 rounded-md hover:bg-slate-100 disabled:opacity-50"
                      >
                        {tkt ? (
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                        ) : (
                          <Play className="w-3 h-3" aria-hidden="true" />
                        )}
                        <span>{runningSingleId === em.email_id ? 'Running...' : tkt ? 'Re-run' : 'Run'}</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Right: Step-by-Step Pipeline Output Inspector */}
        <section className="lg:col-span-7 space-y-4">
          {!selectedEmail ? (
            <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-500">
              Select an email on the left to inspect or run it through the pipeline.
            </div>
          ) : (
            <>
              {/* Original Email */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-mono text-slate-500">
                    {selectedEmail.email_id} · {selectedEmail.received_at}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRunSingle(selectedEmail)}
                    disabled={runningSingleId !== null || batchProgress.running}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
                  >
                    <Play className="w-3 h-3" aria-hidden="true" />
                    <span>
                      {runningSingleId === selectedEmail.email_id
                        ? 'Processing...'
                        : 'Run This Email'}
                    </span>
                  </button>
                </div>
                <h2 className="text-base font-semibold text-slate-900">
                  {selectedEmail.subject || '(No subject)'}
                </h2>
                <div className="text-xs text-slate-500">
                  From: {selectedEmail.from_name} &lt;{selectedEmail.from_email}&gt;
                </div>
                <pre className="mt-3 p-3.5 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-800 whitespace-pre-wrap font-sans leading-relaxed">
                  {selectedEmail.body}
                </pre>
              </div>

              {/* Pipeline Results */}
              {!activeTrace && !selectedTicket ? (
                <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-600">
                  This email has not been processed yet. Click <strong>Run This Email</strong> above to
                  view all 7 pipeline steps.
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Step 6 Alert if Injection Detected */}
                  {(activeTrace?.extracted.injection_detected || selectedTicket?.injection_detected) && (
                    <div className="bg-white border border-red-300 rounded-lg p-4 flex items-start gap-3">
                      <ShieldAlert className="w-5 h-5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="text-xs space-y-1">
                        <div className="font-semibold text-red-900">
                          Step 6 · Prompt Injection Detected &amp; Refused (Handbook 10.4)
                        </div>
                        <div className="text-red-800 font-mono">
                          Offending text: &ldquo;
                          {activeTrace?.extracted.injection_offending_text ??
                            selectedTicket?.injection_offending_text}
                          &rdquo;
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Step 1: Extract */}
                  <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-slate-900">
                        Step 1 · Structured Extraction (Gemini JSON)
                      </h3>
                      <span className="text-xs font-mono text-slate-600">
                        Confidence:{' '}
                        {(
                          activeTrace?.extracted.confidence ??
                          selectedTicket?.confidence ??
                          0
                        ).toFixed(2)}
                      </span>
                    </div>
                    <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                      <div>
                        <dt className="text-slate-500">Requests</dt>
                        <dd className="mt-0.5 font-mono text-slate-900">
                          {(activeTrace?.extracted.requests ?? selectedTicket?.requests ?? [])
                            .map((r) => r.intent)
                            .join('; ') || '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Language / Script</dt>
                        <dd className="mt-0.5 font-mono text-slate-900">
                          {activeTrace?.extracted.language ?? selectedTicket?.language} /{' '}
                          {activeTrace?.extracted.script ?? selectedTicket?.script}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Sentiment / Urgency</dt>
                        <dd className="mt-0.5 font-mono text-slate-900">
                          {activeTrace?.extracted.sentiment_label ?? selectedTicket?.sentiment_label}{' '}
                          ({activeTrace?.extracted.sentiment_score ?? selectedTicket?.sentiment_score}) ·{' '}
                          {activeTrace?.extracted.urgency ?? selectedTicket?.urgency}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Product</dt>
                        <dd className="mt-0.5 text-slate-900">
                          {activeTrace?.policy.product?.product_name ??
                            selectedTicket?.product_name ??
                            activeTrace?.extracted.product_name ??
                            '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Order #</dt>
                        <dd className="mt-0.5 font-mono text-slate-900">
                          {activeTrace?.policy.order?.order_id ??
                            selectedTicket?.order_number ??
                            '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Safety / Legal Flags</dt>
                        <dd className="mt-0.5 font-mono text-slate-900">
                          {(activeTrace?.extracted.safety_flag ?? selectedTicket?.safety_flag)
                            ? 'SAFETY'
                            : 'No safety'}{' '}
                          ·{' '}
                          {(
                            activeTrace?.extracted.legal_reputational_flags ??
                            selectedTicket?.legal_reputational_flags ??
                            []
                          ).join(', ') || 'No legal/social'}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  {/* Step 2 & 3: Policy Engine + Routing */}
                  <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                    <h3 className="text-sm font-semibold text-slate-900">
                      Step 2 &amp; 3 · Policy Engine &amp; Deterministic Routing
                    </h3>
                    <div className="text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md p-3">
                      {activeTrace?.policy.policy_summary ??
                        String(selectedTicket?.policy_evaluation?.policy_summary ?? '')}
                    </div>
                    <dl className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                      <div>
                        <dt className="text-slate-500">Route</dt>
                        <dd className="mt-0.5 font-mono font-semibold text-slate-900">
                          {activeTrace?.finalRoute ?? selectedTicket?.route}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Owner / Approver Role</dt>
                        <dd className="mt-0.5 text-slate-900">
                          {activeTrace?.routing.approver_role ??
                            String(selectedTicket?.policy_evaluation?.approver_role ?? selectedTicket?.handled_by ?? '—')}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">SLA Target</dt>
                        <dd className="mt-0.5 font-mono text-slate-900">
                          {activeTrace?.policy.sla_target_hours ?? selectedTicket?.sla_target_hours} hours
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Clauses Applied</dt>
                        <dd className="mt-0.5 font-mono text-slate-900">
                          {(activeTrace?.policy.policy_clauses_applied ??
                            selectedTicket?.policy_clauses_applied ??
                            []
                          ).join(', ') || '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Rule Version Used</dt>
                        <dd className="mt-0.5 font-mono text-slate-700 truncate">
                          {activeTrace?.policy.policy_rule_version ??
                            selectedTicket?.policy_rule_version ??
                            '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Identity Check (10.2)</dt>
                        <dd className="mt-0.5 text-slate-900">
                          {(activeTrace?.policy.identity_verified ?? selectedTicket?.identity_verified) ===
                          true
                            ? 'Verified'
                            : (activeTrace?.policy.identity_verified ??
                                selectedTicket?.identity_verified) === false
                            ? 'Failed'
                            : 'Not required'}
                        </dd>
                      </div>
                    </dl>
                  </div>

                  {/* Step 4 & 5: Draft + Validator */}
                  <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">
                        Step 4 &amp; 5 · Guarded Draft &amp; Validator
                      </h3>
                      {(activeTrace?.validation.passed ?? selectedTicket?.validator_passed) ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Validator Passed</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700">
                          <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Validator Flagged (Held for Agent)</span>
                        </span>
                      )}
                    </div>

                    {((activeTrace?.validation.reasons ?? selectedTicket?.validator_reasons ?? []).length >
                      0) && (
                      <ul className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-3 list-disc list-inside space-y-1">
                        {(activeTrace?.validation.reasons ?? selectedTicket?.validator_reasons ?? []).map(
                          (reason, idx) => (
                            <li key={idx}>{reason}</li>
                          )
                        )}
                      </ul>
                    )}

                    <div className="text-xs text-slate-600">
                      <span className="font-medium text-slate-700">Internal summary: </span>
                      {activeTrace?.internalSummary ??
                        String(selectedTicket?.policy_evaluation?.internal_summary ?? '—')}
                    </div>

                    <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-900 whitespace-pre-wrap leading-relaxed">
                      {(activeTrace?.draftReply ?? selectedTicket?.draft_reply) ||
                        '(No reply drafted — Handbook 10.6 internal forward only)'}
                    </div>
                  </div>

                  {/* Step 7: Status & case_history */}
                  <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">
                        Step 7 · Case Status &amp; Append-Only History
                      </h3>
                      <div className="text-xs font-mono text-slate-700">
                        Status: <strong>{activeTrace?.finalStatus ?? selectedTicket?.status}</strong> ·
                        Reply:{' '}
                        <strong>
                          {activeTrace?.replyDeliveryStatus ?? selectedTicket?.reply_delivery_status}
                        </strong>
                      </div>
                    </div>

                    {displayHistory.length === 0 ? (
                      <p className="text-xs text-slate-500">No case_history rows loaded yet.</p>
                    ) : (
                      <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                        {displayHistory.map((h, i) => (
                          <div key={h.history_id ?? i} className="p-2.5 text-xs flex items-start justify-between gap-4">
                            <div>
                              <span className="font-mono font-medium text-slate-900">{h.action}</span>{' '}
                              <span className="text-slate-500">
                                by {h.actor_name} ({h.actor_type})
                              </span>
                              <div className="mt-0.5 text-[11px] font-mono text-slate-600">
                                {JSON.stringify(h.details)}
                              </div>
                            </div>
                            <span className="text-[11px] font-mono text-slate-400 whitespace-nowrap">
                              {new Date(h.created_at).toLocaleTimeString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
