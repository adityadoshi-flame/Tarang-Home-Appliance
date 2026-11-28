import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Send,
  ShieldCheck,
  UserCheck,
  ArrowRightLeft,
  Gift,
  Lock,
  Forward,
} from 'lucide-react';
import { getSupabaseClient } from '../lib/supabaseClient';
import type { CaseHistoryRow, InboundEmailRow } from '../lib/pipeline';
import type { DecisionRightRow, PolicyRuleRow, RoutingConfigRow } from '../lib/phase1Check';
import type {
  CustomerRecord,
  OrderRecord,
  ProductRecord,
  ServiceVisitRecord,
} from '../lib/policyEngine';
import {
  STAFF_ROLES,
  RESOLUTION_BASES,
  computeCaseSla,
  evaluateRoleAuthority,
  readGoodwillLimits,
  requiredRoleForGoodwill,
  validateHumanEditedReply,
  type ResolutionBasis,
  type StaffRole,
  type TicketRecord,
} from '../lib/workbenchRules';

interface StaffWorkbenchViewProps {
  initialTicketId?: string | null;
}

type QueueTab =
  | 'all_active'
  | 'my_queue'
  | 'agent_review'
  | 'escalated'
  | 'finance'
  | 'service_ops'
  | 'no_reply'
  | 'resolved_closed';

export function StaffWorkbenchView({ initialTicketId }: StaffWorkbenchViewProps) {
  const [actingRole, setActingRole] = useState<StaffRole>('Service agent');
  const [staffName, setStaffName] = useState<string>(STAFF_ROLES[0].defaultPerson);
  const [queueTab, setQueueTab] = useState<QueueTab>('all_active');
  const [searchQuery, setSearchQuery] = useState('');

  const [tickets, setTickets] = useState<TicketRecord[]>([]);
  const [emailsById, setEmailsById] = useState<Record<string, InboundEmailRow>>({});
  const [customersById, setCustomersById] = useState<Record<string, CustomerRecord>>({});
  const [ordersById, setOrdersById] = useState<Record<string, OrderRecord>>({});
  const [productsBySku, setProductsBySku] = useState<Record<string, ProductRecord>>({});
  const [visits, setVisits] = useState<ServiceVisitRecord[]>([]);
  const [policyRules, setPolicyRules] = useState<PolicyRuleRow[]>([]);
  const [decisionRights, setDecisionRights] = useState<DecisionRightRow[]>([]);
  const [routingConfig, setRoutingConfig] = useState<RoutingConfigRow | null>(null);
  const [historyByTicket, setHistoryByTicket] = useState<Record<string, CaseHistoryRow[]>>({});

  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(initialTicketId ?? null);
  const [editedReply, setEditedReply] = useState('');
  const [resolutionBasis, setResolutionBasis] = useState<ResolutionBasis | ''>('');
  const [goodwillAmountInput, setGoodwillAmountInput] = useState('500');
  const [goodwillReasonInput, setGoodwillReasonInput] = useState('');
  const [reassignTargetRole, setReassignTargetRole] = useState<StaffRole>('Team leader');
  const [reassignNote, setReassignNote] = useState('');

  const [loading, setLoading] = useState(true);
  const [savingAction, setSavingAction] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadWorkbenchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sb = await getSupabaseClient();
      const [
        tktRes,
        emRes,
        custRes,
        ordRes,
        prodRes,
        visRes,
        rulesRes,
        drRes,
        rcRes,
      ] = await Promise.all([
        sb.from('tickets').select('*').order('received_at', { ascending: true }),
        sb.from('inbound_emails').select('*'),
        sb.from('customers').select('*'),
        sb.from('orders').select('*'),
        sb.from('products').select('*'),
        sb.from('service_visits').select('*'),
        sb.from('policy_rules').select('*'),
        sb.from('decision_rights').select('*'),
        sb.from('routing_config').select('*').eq('config_id', 'default').maybeSingle(),
      ]);

      if (tktRes.error) throw new Error(tktRes.error.message);
      if (emRes.error) throw new Error(emRes.error.message);

      const loadedTickets = (tktRes.data ?? []) as TicketRecord[];
      const emMap: Record<string, InboundEmailRow> = {};
      for (const e of (emRes.data ?? []) as InboundEmailRow[]) emMap[e.email_id] = e;

      const custMap: Record<string, CustomerRecord> = {};
      for (const c of (custRes.data ?? []) as CustomerRecord[]) custMap[c.customer_id] = c;

      const ordMap: Record<string, OrderRecord> = {};
      for (const o of (ordRes.data ?? []) as OrderRecord[]) ordMap[o.order_id.toUpperCase()] = o;

      const prodMap: Record<string, ProductRecord> = {};
      for (const p of (prodRes.data ?? []) as ProductRecord[]) prodMap[p.sku] = p;

      setTickets(loadedTickets);
      setEmailsById(emMap);
      setCustomersById(custMap);
      setOrdersById(ordMap);
      setProductsBySku(prodMap);
      setVisits((visRes.data ?? []) as ServiceVisitRecord[]);
      setPolicyRules((rulesRes.data ?? []) as PolicyRuleRow[]);
      setDecisionRights((drRes.data ?? []) as DecisionRightRow[]);
      setRoutingConfig((rcRes.data as RoutingConfigRow | null) ?? null);

      setSelectedTicketId((prev) => {
        if (initialTicketId && loadedTickets.some((t) => t.ticket_id === initialTicketId)) {
          return initialTicketId;
        }
        if (prev && loadedTickets.some((t) => t.ticket_id === prev)) return prev;
        return loadedTickets[0]?.ticket_id ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Staff Workbench.');
    } finally {
      setLoading(false);
    }
  }, [initialTicketId]);

  useEffect(() => {
    void loadWorkbenchData();
  }, [loadWorkbenchData]);

  useEffect(() => {
    if (initialTicketId) {
      setSelectedTicketId(initialTicketId);
      setQueueTab('all_active');
    }
  }, [initialTicketId]);

  const selectedTicket = useMemo(
    () => tickets.find((t) => t.ticket_id === selectedTicketId) ?? null,
    [tickets, selectedTicketId]
  );

  // Sync draft editor & goodwill fields when selecting a ticket
  useEffect(() => {
    if (!selectedTicket) return;
    setEditedReply(selectedTicket.final_reply ?? selectedTicket.draft_reply ?? '');
    setGoodwillAmountInput(
      selectedTicket.goodwill_amount_inr > 0 ? String(selectedTicket.goodwill_amount_inr) : '500'
    );
    setGoodwillReasonInput(
      String(selectedTicket.policy_evaluation?.goodwill_reason ?? '')
    );
    setResolutionBasis(
      selectedTicket.route === 'NO_REPLY' ? 'internal_forward_completed' : ''
    );
    setFeedback(null);
    setError(null);
  }, [selectedTicket?.ticket_id]);

  // Load case_history for selected ticket
  useEffect(() => {
    if (!selectedTicketId || historyByTicket[selectedTicketId]) return;
    let cancelled = false;
    (async () => {
      try {
        const sb = await getSupabaseClient();
        const { data } = await sb
          .from('case_history')
          .select('*')
          .eq('ticket_id', selectedTicketId)
          .order('created_at', { ascending: true });
        if (!cancelled && data) {
          setHistoryByTicket((prev) => ({
            ...prev,
            [selectedTicketId]: data as CaseHistoryRow[],
          }));
        }
      } catch {
        // non-blocking
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedTicketId, historyByTicket]);

  const referenceAsOfIso = useMemo(() => {
    if (routingConfig?.simulated_as_of) return routingConfig.simulated_as_of;
    if (tickets.length === 0) return new Date().toISOString();
    const maxMs = tickets.reduce((m, t) => {
      const ms = new Date(t.received_at).getTime();
      return ms > m ? ms : m;
    }, 0);
    return new Date(maxMs + 2 * 3600 * 1000).toISOString();
  }, [routingConfig?.simulated_as_of, tickets]);

  const goodwillLimits = useMemo(() => readGoodwillLimits(policyRules), [policyRules]);

  const filteredTickets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tickets.filter((t) => {
      const isDone = t.status === 'Resolved' || t.status === 'Closed';
      if (queueTab === 'all_active' && isDone) return false;
      if (queueTab === 'resolved_closed' && !isDone) return false;
      if (queueTab === 'my_queue') {
        if (isDone) return false;
        const auth = evaluateRoleAuthority({
          actingRole,
          ticket: t,
          decisionRights,
          policyRules,
        });
        if (!auth.canApproveReply && !(t.handled_by ?? '').includes(actingRole)) return false;
      }
      if (queueTab === 'agent_review' && (t.route !== 'AGENT_REVIEW' || isDone)) return false;
      if (
        queueTab === 'escalated' &&
        (isDone ||
          !(
            t.route === 'ESCALATE_QUALITY_SAFETY' ||
            t.route === 'ESCALATE_LEGAL_COMMS' ||
            t.status === 'Escalated' ||
            t.handled_by === 'Head of Customer Service'
          ))
      ) {
        return false;
      }
      if (queueTab === 'finance' && (t.route !== 'ESCALATE_FINANCE' || isDone)) return false;
      if (queueTab === 'service_ops' && (t.route !== 'ESCALATE_SERVICE' || isDone)) return false;
      if (queueTab === 'no_reply' && (t.route !== 'NO_REPLY' || isDone)) return false;

      if (!q) return true;
      const email = emailsById[t.email_id];
      const cust = t.customer_id ? customersById[t.customer_id] : undefined;
      return (
        t.email_id.toLowerCase().includes(q) ||
        t.ticket_code.toLowerCase().includes(q) ||
        (t.order_number ?? '').toLowerCase().includes(q) ||
        (t.product_name ?? '').toLowerCase().includes(q) ||
        (email?.subject ?? '').toLowerCase().includes(q) ||
        (email?.from_name ?? '').toLowerCase().includes(q) ||
        (cust?.full_name ?? '').toLowerCase().includes(q)
      );
    });
  }, [tickets, queueTab, searchQuery, actingRole, decisionRights, policyRules, emailsById, customersById]);

  useEffect(() => {
    if (filteredTickets.length === 0) return;
    if (!selectedTicketId || !filteredTickets.some((t) => t.ticket_id === selectedTicketId)) {
      setSelectedTicketId(filteredTickets[0].ticket_id);
    }
  }, [filteredTickets, selectedTicketId]);

  const queueCounts = useMemo(() => {
    const active = tickets.filter((t) => t.status !== 'Resolved' && t.status !== 'Closed');
    return {
      all_active: active.length,
      my_queue: active.filter((t) => {
        const auth = evaluateRoleAuthority({
          actingRole,
          ticket: t,
          decisionRights,
          policyRules,
        });
        return auth.canApproveReply || t.handled_by === actingRole;
      }).length,
      agent_review: active.filter((t) => t.route === 'AGENT_REVIEW').length,
      escalated: active.filter(
        (t) =>
          t.route === 'ESCALATE_QUALITY_SAFETY' ||
          t.route === 'ESCALATE_LEGAL_COMMS' ||
          t.status === 'Escalated' ||
          t.handled_by === 'Head of Customer Service'
      ).length,
      finance: active.filter((t) => t.route === 'ESCALATE_FINANCE').length,
      service_ops: active.filter((t) => t.route === 'ESCALATE_SERVICE').length,
      no_reply: active.filter((t) => t.route === 'NO_REPLY').length,
      resolved_closed: tickets.filter((t) => t.status === 'Resolved' || t.status === 'Closed')
        .length,
    };
  }, [tickets, actingRole, decisionRights, policyRules]);

  const selectedEmail = selectedTicket ? emailsById[selectedTicket.email_id] ?? null : null;
  const selectedCustomer =
    selectedTicket?.customer_id ? customersById[selectedTicket.customer_id] ?? null : null;
  const selectedOrder =
    selectedTicket?.order_number
      ? ordersById[selectedTicket.order_number.toUpperCase()] ?? null
      : null;
  const selectedProduct =
    selectedTicket?.product_sku ? productsBySku[selectedTicket.product_sku] ?? null : null;
  const selectedVisits = useMemo(() => {
    if (!selectedTicket) return [];
    if (selectedTicket.order_number) {
      return visits.filter(
        (v) => v.order_id.toUpperCase() === selectedTicket.order_number!.toUpperCase()
      );
    }
    if (selectedTicket.customer_id) {
      return visits.filter((v) => v.customer_id === selectedTicket.customer_id);
    }
    return [];
  }, [selectedTicket, visits]);

  const authority = useMemo(() => {
    if (!selectedTicket) return null;
    return evaluateRoleAuthority({
      actingRole,
      ticket: selectedTicket,
      decisionRights,
      policyRules,
    });
  }, [actingRole, selectedTicket, decisionRights, policyRules]);

  const liveDraftValidation = useMemo(() => {
    if (!selectedTicket || selectedTicket.route === 'NO_REPLY') return null;
    const knownOrders = Object.keys(ordersById);
    return validateHumanEditedReply({
      editedReply,
      ticket: selectedTicket,
      knownOrderNumbers: knownOrders,
    });
  }, [editedReply, selectedTicket, ordersById]);

  const actorDisplayName = `${staffName.trim() || actingRole} (${actingRole})`;

  async function persistTicketUpdate(
    ticket: TicketRecord,
    ticketPatch: Partial<TicketRecord>,
    historyAction: string,
    historyDetails: Record<string, unknown>,
    successMsg: string
  ) {
    setSavingAction(true);
    setError(null);
    setFeedback(null);
    try {
      const sb = await getSupabaseClient();
      const nowIso = new Date().toISOString();

      const { data: updTicket, error: updErr } = await sb
        .from('tickets')
        .update({
          ...ticketPatch,
          updated_at: nowIso,
        })
        .eq('ticket_id', ticket.ticket_id)
        .select('*')
        .single();

      if (updErr) throw new Error(updErr.message);

      const { data: histRow, error: histErr } = await sb
        .from('case_history')
        .insert({
          ticket_id: ticket.ticket_id,
          action: historyAction,
          actor_type: 'person',
          actor_name: actorDisplayName,
          details: historyDetails,
        })
        .select('*')
        .single();

      if (histErr) throw new Error(histErr.message);

      setTickets((prev) =>
        prev.map((row) => (row.ticket_id === ticket.ticket_id ? (updTicket as TicketRecord) : row))
      );
      setHistoryByTicket((prev) => ({
        ...prev,
        [ticket.ticket_id]: [...(prev[ticket.ticket_id] ?? []), histRow as CaseHistoryRow],
      }));
      setFeedback(successMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Database update failed.');
    } finally {
      setSavingAction(false);
    }
  }

  async function handleApproveAndSend() {
    if (!selectedTicket || !authority) return;
    if (!authority.canApproveReply) {
      setError(authority.approveReplyReason);
      return;
    }
    if (!editedReply.trim()) {
      setError('Reply text cannot be empty.');
      return;
    }
    if (liveDraftValidation && !liveDraftValidation.passed) {
      setError(
        `Policy check blocked send: ${liveDraftValidation.reasons.join(' ')}`
      );
      return;
    }

    const nowIso = new Date().toISOString();
    await persistTicketUpdate(
      selectedTicket,
      {
        final_reply: editedReply.trim(),
        reply_delivery_status: 'Sent',
        first_response_at: selectedTicket.first_response_at ?? nowIso,
        approved_by: actorDisplayName,
        handled_by: actorDisplayName,
        validator_passed: true,
        validator_reasons: [],
      },
      'REPLY_APPROVED_SENT',
      {
        role: actingRole,
        delivery_status: 'Sent',
        note: 'Reply recorded as Sent in tickets (no external email sent). Clause 2.4 requires separate issue closure to mark Resolved.',
      },
      'Reply approved and recorded as "Sent" in tickets. Remember: under Clause 2.4, mark Resolved only once the underlying issue is addressed.'
    );
  }

  async function handleForwardInternal10_6() {
    if (!selectedTicket) return;
    await persistTicketUpdate(
      selectedTicket,
      {
        reply_delivery_status: 'Not sent',
        handled_by: actorDisplayName,
        approved_by: actorDisplayName,
      },
      'FORWARDED_INTERNALLY_10_6',
      {
        clause: '10.6',
        note: 'Non-customer message forwarded internally to relevant department; no customer reply sent.',
      },
      'Logged internal forward (Clause 10.6). No reply sent.'
    );
  }

  async function handleVerifyIdentity() {
    if (!selectedTicket) return;
    await persistTicketUpdate(
      selectedTicket,
      {
        identity_verified: true,
        identity_verification_note: `Confirmed manually by ${actorDisplayName} (Clause 10.2 / 10.3).`,
        handled_by: actorDisplayName,
      },
      'IDENTITY_VERIFIED',
      {
        clause: '10.2',
        verified_by: actorDisplayName,
      },
      'Customer identity marked verified and appended to case_history.'
    );
  }

  async function handleIssueGoodwill() {
    if (!selectedTicket || !authority) return;
    if (selectedTicket.route === 'ESCALATE_QUALITY_SAFETY') {
      setError('Blocked by Clause 8.1: safety incidents must never be offered goodwill compensation.');
      return;
    }
    if (selectedTicket.route === 'ESCALATE_LEGAL_COMMS') {
      setError('Blocked by Clause 9.1: legal/media cases must never be offered goodwill compensation.');
      return;
    }
    if (selectedTicket.primary_request_type === 'price_query') {
      setError('Blocked by Clause 7.1: goodwill credit is for service failures, not price changes.');
      return;
    }
    const amt = Number(goodwillAmountInput);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError('Enter a valid positive voucher amount in INR.');
      return;
    }
    if (amt > authority.maxGoodwillInr) {
      const needed = requiredRoleForGoodwill(amt, goodwillLimits);
      setError(
        `Blocked by Clause 7.3 / policy_rules: ${actingRole} limit is ₹${authority.maxGoodwillInr}. Switch role to ${needed} or escalate this case.`
      );
      return;
    }

    await persistTicketUpdate(
      selectedTicket,
      {
        goodwill_amount_inr: amt,
        goodwill_approver_role: actingRole,
        handled_by: actorDisplayName,
        policy_evaluation: {
          ...selectedTicket.policy_evaluation,
          goodwill_eligible: true,
          goodwill_reason:
            goodwillReasonInput.trim() ||
            String(selectedTicket.policy_evaluation?.goodwill_reason || 'Service failure voucher (7.1)'),
          goodwill_form: 'Tarang website voucher (12 months validity, Clause 7.2)',
        },
      },
      'GOODWILL_VOUCHER_APPROVED',
      {
        amount_inr: amt,
        form: '12-month website voucher (Clause 7.2, never cash)',
        reason: goodwillReasonInput.trim() || 'Service failure (Clause 7.1)',
        approver_role: actingRole,
      },
      `Approved ₹${amt} goodwill voucher (12-month website voucher, Clause 7.2) as ${actingRole}.`
    );
  }

  async function handleNotifyComms9_2() {
    if (!selectedTicket) return;
    await persistTicketUpdate(
      selectedTicket,
      {
        handled_by: actorDisplayName,
        policy_evaluation: {
          ...selectedTicket.policy_evaluation,
          communications_notified: true,
        },
      },
      'COMMUNICATIONS_NOTIFIED_9_2',
      {
        clause: '9.2',
        notified_by: actorDisplayName,
      },
      'Communications team notified under Clause 9.2.'
    );
  }

  async function handleReassign() {
    if (!selectedTicket) return;
    const routeByRole: Record<StaffRole, string> = {
      'Service agent': 'AGENT_REVIEW',
      'Team leader': 'AGENT_REVIEW',
      'Head of Customer Service': 'AGENT_REVIEW',
      'Service Operations': 'ESCALATE_SERVICE',
      Finance: 'ESCALATE_FINANCE',
      'Legal and Communications': 'ESCALATE_LEGAL_COMMS',
      'Quality and Safety': 'ESCALATE_QUALITY_SAFETY',
    };
    const nextStatus =
      reassignTargetRole === 'Quality and Safety' ||
      reassignTargetRole === 'Legal and Communications' ||
      reassignTargetRole === 'Head of Customer Service'
        ? 'Escalated'
        : 'In progress';

    await persistTicketUpdate(
      selectedTicket,
      {
        route: routeByRole[reassignTargetRole],
        handled_by: reassignTargetRole,
        status: nextStatus,
      },
      'REASSIGNED_TEAM',
      {
        to_role: reassignTargetRole,
        note: reassignNote.trim() || 'Escalated/reassigned from Staff Workbench',
      },
      `Case reassigned to ${reassignTargetRole} and logged in case_history.`
    );
    setReassignNote('');
  }

  async function handleStatusTransition(
    nextStatus: 'Awaiting customer' | 'Resolved' | 'Closed' | 'In progress'
  ) {
    if (!selectedTicket || !authority) return;
    if (nextStatus === 'Resolved') {
      const check = authority.canMarkResolved(resolutionBasis);
      if (!check.allowed) {
        setError(check.reason);
        return;
      }
    }
    if (nextStatus === 'Closed' && !authority.canCloseCase) {
      setError(`Role ${actingRole} is not authorized to close this case.`);
      return;
    }

    await persistTicketUpdate(
      selectedTicket,
      {
        status: nextStatus,
        handled_by: actorDisplayName,
        policy_evaluation: {
          ...selectedTicket.policy_evaluation,
          ...(nextStatus === 'Resolved' ? { resolution_basis: resolutionBasis } : {}),
        },
      },
      nextStatus === 'Resolved'
        ? 'CASE_RESOLVED_2_4'
        : nextStatus === 'Closed'
        ? 'CASE_CLOSED_2_4'
        : 'STATUS_UPDATED',
      {
        from_status: selectedTicket.status,
        to_status: nextStatus,
        ...(nextStatus === 'Resolved' ? { clause_2_4_basis: resolutionBasis } : {}),
      },
      `Case status updated to "${nextStatus}" and appended to case_history.`
    );
  }

  const selectedHistory = selectedTicket ? historyByTicket[selectedTicket.ticket_id] ?? [] : [];
  const selectedSla = selectedTicket ? computeCaseSla(selectedTicket, referenceAsOfIso) : null;

  return (
    <div className="space-y-6">
      {/* Acting-As Role & Policy Authority Strip */}
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">
              Staff Workbench (Role-Enforced Approvals &amp; Case Resolution)
            </h1>
            <p className="mt-1 text-xs text-slate-600">
              Authorities enforced live from <span className="font-mono">decision_rights</span> &amp;{' '}
              <span className="font-mono">policy_rules</span>. {goodwillLimits.ruleSummary}.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div>
              <label htmlFor="wb-role" className="block text-[11px] text-slate-500">
                Acting as Role
              </label>
              <select
                id="wb-role"
                value={actingRole}
                onChange={(e) => {
                  const next = e.target.value as StaffRole;
                  setActingRole(next);
                  const found = STAFF_ROLES.find((r) => r.role === next);
                  if (found) setStaffName(found.defaultPerson);
                  setError(null);
                  setFeedback(null);
                }}
                className="mt-1 px-3 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-900"
              >
                {STAFF_ROLES.map((r) => (
                  <option key={r.role} value={r.role}>
                    {r.role}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="wb-name" className="block text-[11px] text-slate-500">
                Staff Member Name (logged in case_history)
              </label>
              <input
                id="wb-name"
                type="text"
                value={staffName}
                onChange={(e) => setStaffName(e.target.value)}
                className="mt-1 px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 w-48"
              />
            </div>
          </div>
        </div>

        <div className="mt-4 pt-3 border-t border-slate-200 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
          <span>
            <strong className="text-slate-900">{actingRole}:</strong>{' '}
            {STAFF_ROLES.find((r) => r.role === actingRole)?.remit}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">
            Goodwill cap:{' '}
            {actingRole === 'Head of Customer Service'
              ? 'Unlimited (> ₹' + goodwillLimits.teamLeaderLimit + ')'
              : actingRole === 'Team leader'
              ? '₹' + goodwillLimits.teamLeaderLimit
              : actingRole === 'Service agent'
              ? '₹' + goodwillLimits.agentLimit
              : '₹0 (CS roles only)'}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">
            Clause 3.6 Exceptions: {actingRole === 'Head of Customer Service' ? 'Allowed' : 'Restricted'}
          </span>
        </div>
      </section>

      {/* Queue Filter Tabs & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          {(
            [
              ['all_active', 'All Active'],
              ['my_queue', 'My Role Queue'],
              ['agent_review', 'Agent Review'],
              ['escalated', 'Escalated'],
              ['finance', 'Finance'],
              ['service_ops', 'Service Ops'],
              ['no_reply', 'No Reply (10.6)'],
              ['resolved_closed', 'Resolved / Closed'],
            ] as [QueueTab, string][]
          ).map(([tabId, label]) => (
            <button
              key={tabId}
              type="button"
              onClick={() => setQueueTab(tabId)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                queueTab === tabId
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label} ({queueCounts[tabId]})
            </button>
          ))}
        </div>

        <input
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search ticket, order, customer..."
          aria-label="Search workbench cases"
          className="w-full sm:w-72 px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400"
        />
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Case Queue */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between text-xs">
            <span className="font-medium text-slate-700">Case Queue</span>
            <span className="font-mono text-slate-500">{filteredTickets.length} cases</span>
          </div>

          <div className="max-h-[760px] overflow-y-auto divide-y divide-slate-200">
            {loading ? (
              <div className="p-6 text-xs text-slate-500">Loading tickets from Supabase...</div>
            ) : filteredTickets.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 space-y-2">
                <p>No cases in this queue.</p>
                {tickets.length === 0 && (
                  <p>Run emails in Pipeline Runner first to create tickets.</p>
                )}
              </div>
            ) : (
              filteredTickets.map((t) => {
                const email = emailsById[t.email_id];
                const isSelected = t.ticket_id === selectedTicketId;
                const sla = computeCaseSla(t, referenceAsOfIso);
                return (
                  <button
                    key={t.ticket_id}
                    type="button"
                    onClick={() => setSelectedTicketId(t.ticket_id)}
                    className={`w-full text-left p-3.5 transition-colors block ${
                      isSelected ? 'bg-slate-100' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                      <span className="text-slate-700">
                        {t.email_id} · {t.ticket_code}
                      </span>
                      <span
                        className={
                          sla.state === 'Breached'
                            ? 'text-red-700 font-medium'
                            : sla.state === 'At_Risk'
                            ? 'text-amber-700 font-medium'
                            : sla.state === 'Responded_OnTime'
                            ? 'text-emerald-700'
                            : 'text-slate-500'
                        }
                      >
                        {sla.label}
                      </span>
                    </div>

                    <div className="mt-1 text-xs font-medium text-slate-900 truncate">
                      {email?.subject || t.primary_request_type || '(No subject)'}
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500">
                      <span>{email?.from_name || t.customer_id || 'Unknown'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-700">{t.status}</span>
                      <span aria-hidden="true">·</span>
                      <span>Owner: {t.handled_by || 'Unassigned'}</span>
                      <span aria-hidden="true">·</span>
                      <span>Reply: {t.reply_delivery_status}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Right: Case Detail & Actions */}
        <section className="lg:col-span-7 space-y-4">
          {!selectedTicket ? (
            <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-500">
              Select a case on the left to inspect policy facts, approve replies, or update status.
            </div>
          ) : (
            <>
              {error && (
                <div className="bg-white border border-red-300 rounded-lg p-4 flex items-start gap-2.5 text-xs text-red-800">
                  <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              {feedback && (
                <div className="bg-white border border-emerald-300 rounded-lg p-4 flex items-start gap-2.5 text-xs text-emerald-800">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{feedback}</span>
                </div>
              )}

              {/* Header & Original Customer Message */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-mono text-slate-500">
                    {selectedTicket.email_id} · {selectedTicket.ticket_code} · Received{' '}
                    {new Date(selectedTicket.received_at).toLocaleString()}
                  </div>
                  <div className="font-mono text-slate-900">
                    Status: <strong>{selectedTicket.status}</strong> · SLA:{' '}
                    <span
                      className={
                        selectedSla?.state === 'Breached'
                          ? 'text-red-700 font-semibold'
                          : selectedSla?.state === 'At_Risk'
                          ? 'text-amber-700 font-semibold'
                          : 'text-slate-700'
                      }
                    >
                      {selectedSla?.label} ({selectedTicket.sla_target_hours}h target)
                    </span>
                  </div>
                </div>

                <h2 className="text-base font-semibold text-slate-900">
                  {selectedEmail?.subject || '(No subject)'}
                </h2>
                <div className="text-xs text-slate-500">
                  From: {selectedEmail?.from_name} &lt;{selectedEmail?.from_email}&gt; · Language:{' '}
                  <span className="font-mono">{selectedTicket.language}</span> ({selectedTicket.script}) ·
                  Sentiment:{' '}
                  <span className="font-mono">
                    {selectedTicket.sentiment_label} ({selectedTicket.sentiment_score})
                  </span>
                </div>

                {selectedEmail && (
                  <pre className="p-3.5 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-800 whitespace-pre-wrap font-sans leading-relaxed">
                    {selectedEmail.body}
                  </pre>
                )}

                {/* Customer / Order / Policy Facts */}
                <dl className="pt-2 border-t border-slate-200 grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <dt className="text-slate-500">Customer</dt>
                    <dd className="mt-0.5 text-slate-900">
                      {selectedCustomer
                        ? `${selectedCustomer.full_name} (${selectedCustomer.city})`
                        : 'Not matched'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Order &amp; Channel</dt>
                    <dd className="mt-0.5 font-mono text-slate-900">
                      {selectedOrder
                        ? `${selectedOrder.order_id} · ${selectedOrder.channel} · ₹${selectedOrder.order_amount_inr}`
                        : selectedTicket.order_number || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Delivery / Batch</dt>
                    <dd className="mt-0.5 font-mono text-slate-900">
                      {selectedOrder
                        ? `${selectedOrder.delivery_date || selectedOrder.order_status} · ${selectedOrder.manufacturing_batch || '—'}`
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Product</dt>
                    <dd className="mt-0.5 text-slate-900">
                      {selectedProduct?.product_name ?? selectedTicket.product_name ?? '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Clauses Applied</dt>
                    <dd className="mt-0.5 font-mono text-slate-900">
                      {(selectedTicket.policy_clauses_applied ?? []).join(', ') || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Assigned Role / Owner</dt>
                    <dd className="mt-0.5 font-medium text-slate-900">
                      {authority?.requiredApproverRole} (current: {selectedTicket.handled_by || '—'})
                    </dd>
                  </div>
                </dl>

                {selectedVisits.length > 0 && (
                  <div className="pt-2 border-t border-slate-200 text-xs">
                    <span className="font-medium text-slate-700">Service Visits: </span>
                    <span className="font-mono text-slate-600">
                      {selectedVisits
                        .map((v) => `${v.visit_id} (${v.visit_type}: ${v.status}${v.scheduled_date ? ' @ ' + v.scheduled_date : ''})`)
                        .join(' · ')}
                    </span>
                  </div>
                )}

                {/* Identity Verification Action if pending */}
                <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="text-slate-600">
                    <span className="font-medium text-slate-800">Identity Check (10.2): </span>
                    {selectedTicket.identity_verified === true
                      ? 'Verified'
                      : selectedTicket.identity_verified === false
                      ? 'Unverified — confirm before sharing order details or acting on returns'
                      : 'Not required'}
                  </div>
                  {selectedTicket.identity_verified === false && (
                    <button
                      type="button"
                      disabled={savingAction}
                      onClick={() => void handleVerifyIdentity()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 bg-white text-slate-900 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                    >
                      <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Confirm Identity Verified</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Reply Approval / Editing Panel */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Reply Review &amp; Approval (Recorded as &ldquo;Sent&rdquo; in tickets)
                  </h3>
                  <span className="text-xs font-mono text-slate-600">
                    Delivery status: <strong>{selectedTicket.reply_delivery_status}</strong>
                  </span>
                </div>

                {selectedTicket.route === 'NO_REPLY' ? (
                  <div className="space-y-3">
                    <p className="text-xs text-slate-600">
                      Handbook Clause 10.6: Non-customer message (sales offer, job application, or vendor spam).
                      Do not send a reply to the sender; forward internally instead.
                    </p>
                    <button
                      type="button"
                      disabled={savingAction}
                      onClick={() => void handleForwardInternal10_6()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
                    >
                      <Forward className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Log Internal Forward (No Reply Sent)</span>
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="text-xs text-slate-600">
                      <span className="font-medium text-slate-800">Internal summary: </span>
                      {String(selectedTicket.policy_evaluation?.internal_summary ?? '—')}
                    </div>

                    {liveDraftValidation && !liveDraftValidation.passed && (
                      <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 space-y-1">
                        <div className="font-medium">Policy Validator Alert (fix before sending):</div>
                        <ul className="list-disc list-inside">
                          {liveDraftValidation.reasons.map((r, idx) => (
                            <li key={idx}>{r}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <textarea
                      rows={5}
                      aria-label="Customer reply draft"
                      value={editedReply}
                      onChange={(e) => setEditedReply(e.target.value)}
                      className="w-full p-3 text-xs bg-white border border-slate-200 rounded-md text-slate-900 leading-relaxed focus:outline-none focus:ring-2 focus:ring-slate-900/15"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="text-xs text-slate-500 flex items-center gap-1.5">
                        {authority?.canApproveReply ? (
                          <>
                            <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                            <span className="text-emerald-800">{authority.approveReplyReason}</span>
                          </>
                        ) : (
                          <>
                            <Lock className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
                            <span className="text-amber-800">{authority?.approveReplyReason}</span>
                          </>
                        )}
                      </div>

                      <button
                        type="button"
                        disabled={
                          savingAction ||
                          !authority?.canApproveReply ||
                          (liveDraftValidation ? !liveDraftValidation.passed : false)
                        }
                        onClick={() => void handleApproveAndSend()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Send className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          {selectedTicket.reply_delivery_status === 'Sent'
                            ? 'Update & Re-record Reply as Sent'
                            : 'Approve & Record Reply as Sent'}
                        </span>
                      </button>
                    </div>
                  </>
                )}
              </div>

              {/* Goodwill Voucher, Reassignment & Clause 2.4 Resolution */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
                {/* Goodwill Voucher */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                      <Gift className="w-4 h-4 text-slate-600" aria-hidden="true" />
                      <span>Goodwill Voucher (Clauses 7.1–7.3)</span>
                    </h3>
                    <span className="text-xs font-mono text-slate-600">
                      Current voucher: ₹{selectedTicket.goodwill_amount_inr || 0}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                    <div className="sm:col-span-3">
                      <label htmlFor="gw-amt" className="block text-[11px] text-slate-500">
                        Amount (₹ voucher)
                      </label>
                      <input
                        id="gw-amt"
                        type="number"
                        min={50}
                        step={50}
                        value={goodwillAmountInput}
                        onChange={(e) => setGoodwillAmountInput(e.target.value)}
                        className="mt-1 w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div className="sm:col-span-6">
                      <label htmlFor="gw-reason" className="block text-[11px] text-slate-500">
                        Service failure reason (7.1)
                      </label>
                      <input
                        id="gw-reason"
                        type="text"
                        value={goodwillReasonInput}
                        onChange={(e) => setGoodwillReasonInput(e.target.value)}
                        placeholder="e.g., Missed visit (5.3) or delay beyond standard"
                        className="mt-1 w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <button
                        type="button"
                        disabled={savingAction}
                        onClick={() => void handleIssueGoodwill()}
                        className="w-full px-3 py-1.5 text-xs font-medium border border-slate-300 bg-white text-slate-900 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                      >
                        Approve Voucher
                      </button>
                    </div>
                  </div>
                </div>

                {/* Clause 9.2 Communications Notification */}
                {selectedTicket.decision_key === 'social_media_risk' && (
                  <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-slate-700">
                      Clause 9.2 Social Media Case — Communications notified:{' '}
                      <strong className="font-mono">
                        {selectedTicket.policy_evaluation?.communications_notified ? 'Yes' : 'No'}
                      </strong>
                    </span>
                    {!selectedTicket.policy_evaluation?.communications_notified && (
                      <button
                        type="button"
                        disabled={savingAction}
                        onClick={() => void handleNotifyComms9_2()}
                        className="px-3 py-1.5 text-xs font-medium border border-slate-300 bg-white text-slate-900 rounded-lg hover:bg-slate-50"
                      >
                        Notify Communications (9.2)
                      </button>
                    )}
                  </div>
                )}

                {/* Reassign / Escalate */}
                <div className="pt-4 border-t border-slate-200 space-y-2">
                  <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                    <ArrowRightLeft className="w-4 h-4 text-slate-600" aria-hidden="true" />
                    <span>Escalate or Reassign Team</span>
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <select
                      aria-label="Reassign target role"
                      value={reassignTargetRole}
                      onChange={(e) => setReassignTargetRole(e.target.value as StaffRole)}
                      className="sm:col-span-4 px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                    >
                      {STAFF_ROLES.map((r) => (
                        <option key={r.role} value={r.role}>
                          {r.role}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={reassignNote}
                      onChange={(e) => setReassignNote(e.target.value)}
                      placeholder="Handoff note for receiving team..."
                      aria-label="Handoff note"
                      className="sm:col-span-5 px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg"
                    />
                    <button
                      type="button"
                      disabled={savingAction}
                      onClick={() => void handleReassign()}
                      className="sm:col-span-3 px-3 py-1.5 text-xs font-medium border border-slate-300 bg-white text-slate-900 rounded-lg hover:bg-slate-50"
                    >
                      Reassign Case
                    </button>
                  </div>
                </div>

                {/* Clause 2.4 Case Resolution & Closure */}
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                      <Clock className="w-4 h-4 text-slate-600" aria-hidden="true" />
                      <span>Case Status &amp; Resolution (Handbook Clause 2.4)</span>
                    </h3>
                    <span className="text-xs text-slate-500">
                      Sending a reply alone never marks a case Resolved.
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                    <select
                      aria-label="Clause 2.4 resolution basis"
                      value={resolutionBasis}
                      onChange={(e) => setResolutionBasis(e.target.value as ResolutionBasis | '')}
                      className="sm:col-span-8 px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="">Select Clause 2.4 resolution basis...</option>
                      {RESOLUTION_BASES.map((b) => (
                        <option key={b.value} value={b.value}>
                          {b.label}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      disabled={savingAction}
                      onClick={() => void handleStatusTransition('Resolved')}
                      className="sm:col-span-4 px-3 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
                    >
                      Mark Resolved (2.4)
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={savingAction || selectedTicket.status === 'Awaiting customer'}
                      onClick={() => void handleStatusTransition('Awaiting customer')}
                      className="px-3 py-1.5 text-xs font-medium border border-slate-200 bg-white text-slate-700 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                    >
                      Set Awaiting Customer
                    </button>
                    <button
                      type="button"
                      disabled={savingAction || selectedTicket.status === 'In progress'}
                      onClick={() => void handleStatusTransition('In progress')}
                      className="px-3 py-1.5 text-xs font-medium border border-slate-200 bg-white text-slate-700 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                    >
                      Set In Progress
                    </button>
                    <button
                      type="button"
                      disabled={savingAction || selectedTicket.status === 'Closed' || !authority?.canCloseCase}
                      onClick={() => void handleStatusTransition('Closed')}
                      className="px-3 py-1.5 text-xs font-medium border border-slate-200 bg-white text-slate-700 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                    >
                      Close Case (2.4 Sign-Off)
                    </button>
                  </div>
                </div>
              </div>

              {/* Append-Only Case History Timeline */}
              <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  Append-Only Case Timeline (<span className="font-mono text-xs">case_history</span>)
                </h3>
                {selectedHistory.length === 0 ? (
                  <p className="text-xs text-slate-500">Loading case history...</p>
                ) : (
                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                    {selectedHistory.map((h) => (
                      <div key={h.history_id} className="p-2.5 text-xs flex items-start justify-between gap-4">
                        <div className="min-w-0">
                          <span className="font-mono font-medium text-slate-900">{h.action}</span>{' '}
                          <span
                            className={
                              h.actor_type === 'person'
                                ? 'text-emerald-800 font-medium'
                                : 'text-slate-500'
                            }
                          >
                            by {h.actor_name} ({h.actor_type})
                          </span>
                          <div className="mt-0.5 text-[11px] font-mono text-slate-600 break-words">
                            {JSON.stringify(h.details)}
                          </div>
                        </div>
                        <span className="text-[11px] font-mono text-slate-400 whitespace-nowrap shrink-0">
                          {new Date(h.created_at).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
