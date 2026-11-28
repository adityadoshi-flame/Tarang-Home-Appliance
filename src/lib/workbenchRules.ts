import type { DecisionRightRow, PolicyRuleRow } from './phase1Check';
import { getPolicyNumber, parseDateSafe, selectActivePolicyRules } from './policyEngine';
import { validateDraftReply, type ValidationResult } from './draftValidator';
import type { RoutingDecision } from './router';

export type StaffRole =
  | 'Service agent'
  | 'Team leader'
  | 'Head of Customer Service'
  | 'Service Operations'
  | 'Finance'
  | 'Legal and Communications'
  | 'Quality and Safety';

export const STAFF_ROLES: { role: StaffRole; defaultPerson: string; remit: string }[] = [
  {
    role: 'Service agent',
    defaultPerson: 'Kavita Deshmukh',
    remit: 'Approve replies, within-window returns, social media cases (11.1)',
  },
  {
    role: 'Team leader',
    defaultPerson: 'Rohan Joshi',
    remit: 'Escalations & Tier-2 goodwill vouchers (7.3)',
  },
  {
    role: 'Head of Customer Service',
    defaultPerson: 'Meera Kulkarni',
    remit: 'Policy exceptions (3.6) & Tier-3 goodwill vouchers (1.0, 7.3)',
  },
  {
    role: 'Service Operations',
    defaultPerson: 'Suresh Nair',
    remit: 'Installations, repairs, visits & Clause 4.3 replacements (11.2)',
  },
  {
    role: 'Finance',
    defaultPerson: 'Priyanka Iyer',
    remit: 'Refund execution, duplicate payments & 6.4 cancellations (11.3)',
  },
  {
    role: 'Legal and Communications',
    defaultPerson: 'Adv. Vikram Sen',
    remit: 'Consumer commissions, legal notices & media (9.1, 11.4)',
  },
  {
    role: 'Quality and Safety',
    defaultPerson: 'Dr. Neha Kulkarni',
    remit: 'Safety hazards (8.1) & Quality Watch defects (8.2, 11.5)',
  },
];

export type ResolutionBasis =
  | 'question_answered_in_full'
  | 'refund_processed'
  | 'repair_or_visit_completed'
  | 'request_declined_with_reasons'
  | 'internal_forward_completed';

export const RESOLUTION_BASES: { value: ResolutionBasis; label: string; clauseNote: string }[] = [
  {
    value: 'question_answered_in_full',
    label: 'Question answered in full',
    clauseNote: 'Handbook 2.4 — customer inquiry completely answered and reply sent',
  },
  {
    value: 'refund_processed',
    label: 'Refund processed / marketplace guided',
    clauseNote: 'Handbook 2.4 & 3.5 — refund credited/initiated or marketplace guidance completed',
  },
  {
    value: 'repair_or_visit_completed',
    label: 'Repair, installation, or replacement completed',
    clauseNote: 'Handbook 2.4 & 11.2 — service action finished',
  },
  {
    value: 'request_declined_with_reasons',
    label: 'Request declined per policy with reasons given',
    clauseNote: 'Handbook 2.4 — polite refusal citing applicable policy clause sent',
  },
  {
    value: 'internal_forward_completed',
    label: 'Non-customer message forwarded internally (no reply)',
    clauseNote: 'Handbook 10.6 — sales/job/spam forwarded to relevant department',
  },
];

export interface TicketRecord {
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
  approved_by: string | null;
  received_at: string;
  sla_target_hours: number;
  first_response_at: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface GoodwillLimits {
  agentLimit: number;
  teamLeaderLimit: number;
  ruleSummary: string;
}

export function readGoodwillLimits(
  policyRules: PolicyRuleRow[],
  asOfDate: Date = new Date()
): GoodwillLimits {
  const active = selectActivePolicyRules(policyRules, asOfDate, null);
  const agent = getPolicyNumber(active, 'agent_goodwill_limit', '7.3');
  const tl = getPolicyNumber(active, 'team_leader_goodwill_limit', '7.3');
  const agentLimit = agent.value ?? 500;
  const teamLeaderLimit = tl.value ?? 2000;
  return {
    agentLimit,
    teamLeaderLimit,
    ruleSummary: `Clause 7.3 limits from policy_rules: Agent ≤ ₹${agentLimit}, Team Leader ≤ ₹${teamLeaderLimit}, Head of CS > ₹${teamLeaderLimit}`,
  };
}

export function maxGoodwillForRole(role: StaffRole, limits: GoodwillLimits): number {
  if (role === 'Head of Customer Service') return Number.POSITIVE_INFINITY;
  if (role === 'Team leader') return limits.teamLeaderLimit;
  if (role === 'Service agent') return limits.agentLimit;
  return 0;
}

export function requiredRoleForGoodwill(amountInr: number, limits: GoodwillLimits): StaffRole {
  if (amountInr <= limits.agentLimit) return 'Service agent';
  if (amountInr <= limits.teamLeaderLimit) return 'Team leader';
  return 'Head of Customer Service';
}

export interface RoleAuthorityCheck {
  requiredApproverRole: string;
  canApproveReply: boolean;
  approveReplyReason: string;
  canApproveException3_6: boolean;
  maxGoodwillInr: number;
  canApproveCurrentGoodwill: boolean;
  canMarkResolved: (basis: ResolutionBasis | '') => { allowed: boolean; reason: string };
  canCloseCase: boolean;
}

export function evaluateRoleAuthority(params: {
  actingRole: StaffRole;
  ticket: TicketRecord;
  decisionRights: DecisionRightRow[];
  policyRules: PolicyRuleRow[];
}): RoleAuthorityCheck {
  const { actingRole, ticket, decisionRights, policyRules } = params;
  const limits = readGoodwillLimits(policyRules);
  const maxGoodwillInr = maxGoodwillForRole(actingRole, limits);

  const dr = ticket.decision_key
    ? decisionRights.find((d) => d.decision_key === ticket.decision_key)
    : undefined;

  let requiredApproverRole = dr?.approver_role || ticket.handled_by || 'Service agent';
  if (ticket.route === 'ESCALATE_QUALITY_SAFETY') requiredApproverRole = 'Quality and Safety';
  else if (ticket.route === 'ESCALATE_LEGAL_COMMS') requiredApproverRole = 'Legal and Communications';
  else if (ticket.route === 'ESCALATE_FINANCE') requiredApproverRole = 'Finance';
  else if (ticket.route === 'ESCALATE_SERVICE') requiredApproverRole = 'Service Operations';
  else if (
    ticket.decision_key === 'return_outside_window' ||
    ticket.policy_clauses_applied.includes('3.6')
  ) {
    requiredApproverRole = 'Head of Customer Service';
  }

  const isHeadOfCs = actingRole === 'Head of Customer Service';
  const isCsLeadOrAgent =
    actingRole === 'Service agent' || actingRole === 'Team leader' || isHeadOfCs;

  let canApproveReply = false;
  let approveReplyReason = '';

  if (ticket.route === 'NO_REPLY') {
    canApproveReply = false;
    approveReplyReason =
      'Non-customer message (Clause 10.6): no reply may be sent; forward internally only.';
  } else if (requiredApproverRole === 'Head of Customer Service') {
    canApproveReply = isHeadOfCs;
    approveReplyReason = canApproveReply
      ? 'Authorized as Head of Customer Service for Clause 3.6 exception.'
      : 'Clause 3.6 policy exception requires Head of Customer Service.';
  } else if (
    requiredApproverRole === 'Quality and Safety' ||
    requiredApproverRole === 'Legal and Communications' ||
    requiredApproverRole === 'Finance' ||
    requiredApproverRole === 'Service Operations'
  ) {
    canApproveReply = actingRole === requiredApproverRole || isHeadOfCs;
    approveReplyReason = canApproveReply
      ? `Authorized as ${actingRole}.`
      : `Case is routed to ${requiredApproverRole}; switch role to ${requiredApproverRole} (or Head of CS) to approve.`;
  } else if (requiredApproverRole === 'Team leader') {
    canApproveReply = actingRole === 'Team leader' || isHeadOfCs;
    approveReplyReason = canApproveReply
      ? `Authorized as ${actingRole}.`
      : 'Requires Team leader or Head of Customer Service.';
  } else {
    canApproveReply = isCsLeadOrAgent;
    approveReplyReason = canApproveReply
      ? `Authorized as ${actingRole}.`
      : `Customer Service queue requires Service agent, Team leader, or Head of CS (currently acting as ${actingRole}).`;
  }

  const canApproveCurrentGoodwill =
    ticket.goodwill_amount_inr <= 0 || maxGoodwillInr >= ticket.goodwill_amount_inr;

  const canMarkResolved = (basis: ResolutionBasis | ''): { allowed: boolean; reason: string } => {
    if (ticket.status === 'Closed') {
      return { allowed: false, reason: 'Case is already Closed.' };
    }
    if (!basis) {
      return {
        allowed: false,
        reason: 'Select a Clause 2.4 resolution basis before marking Resolved.',
      };
    }

    if (ticket.route === 'NO_REPLY') {
      if (basis !== 'internal_forward_completed') {
        return {
          allowed: false,
          reason: 'Non-customer messages (10.6) can only resolve via internal forwarding.',
        };
      }
      if (!isCsLeadOrAgent) {
        return {
          allowed: false,
          reason: 'Switch to a Customer Service role to confirm internal forward.',
        };
      }
      return { allowed: true, reason: 'Clause 10.6 internal forward confirmed.' };
    }

    if (ticket.reply_delivery_status !== 'Sent') {
      return {
        allowed: false,
        reason:
          'Handbook 2.4: approve and record a reply as Sent (answering in full or declining with reasons) before marking Resolved.',
      };
    }

    if (basis === 'refund_processed' && actingRole !== 'Finance' && !isHeadOfCs) {
      const isMarketplace = Boolean(ticket.policy_evaluation?.is_marketplace);
      if (!isMarketplace) {
        return {
          allowed: false,
          reason:
            'Only Finance or Head of Customer Service may confirm a Tarang refund as processed (Clause 11.3).',
        };
      }
    }

    if (
      basis === 'repair_or_visit_completed' &&
      actingRole !== 'Service Operations' &&
      !isHeadOfCs
    ) {
      return {
        allowed: false,
        reason:
          'Only Service Operations or Head of Customer Service may confirm a repair/visit as completed (Clause 11.2).',
      };
    }

    if (!canApproveReply && !isHeadOfCs) {
      return {
        allowed: false,
        reason: `Case belongs to ${requiredApproverRole}.`,
      };
    }

    return { allowed: true, reason: 'Satisfies Handbook Clause 2.4 and Decision Rights.' };
  };

  return {
    requiredApproverRole,
    canApproveReply,
    approveReplyReason,
    canApproveException3_6: isHeadOfCs,
    maxGoodwillInr,
    canApproveCurrentGoodwill,
    canMarkResolved,
    canCloseCase: isCsLeadOrAgent || actingRole === requiredApproverRole,
  };
}

export function validateHumanEditedReply(params: {
  editedReply: string;
  ticket: TicketRecord;
  knownOrderNumbers: string[];
}): ValidationResult {
  const { editedReply, ticket, knownOrderNumbers } = params;
  const evalMeta = (ticket.policy_evaluation ?? {}) as Record<string, unknown>;

  const fakeRouting: RoutingDecision = {
    route: (ticket.route as RoutingDecision['route']) || 'AGENT_REVIEW',
    decision_key: ticket.decision_key || 'return_within_window',
    approver_role: ticket.handled_by || 'Service agent',
    requires_human_approval: true,
    communications_notified: Boolean(evalMeta.communications_notified),
    reason: 'Human review',
    initial_ticket_status: 'In progress',
  };

  return validateDraftReply({
    draftReply: editedReply,
    routing: fakeRouting,
    policy: {
      customer: null,
      order: null,
      product: null,
      visits: [],
      matchedFaqs: [],
      identity_verified: ticket.identity_verified,
      identity_verification_note: ticket.identity_verification_note ?? '',
      behalf_restricted: false,
      channel: typeof evalMeta.channel === 'string' ? evalMeta.channel : null,
      is_marketplace: Boolean(evalMeta.is_marketplace),
      days_since_delivery:
        typeof evalMeta.days_since_delivery === 'number' ? evalMeta.days_since_delivery : null,
      hours_since_delivery: null,
      within_return_window:
        typeof evalMeta.within_return_window === 'boolean'
          ? evalMeta.within_return_window
          : null,
      within_doa_window: null,
      within_transit_damage_window: null,
      return_window_days_used: null,
      warranty_status:
        (evalMeta.warranty_status as
          | 'in_warranty'
          | 'out_of_warranty'
          | 'not_delivered'
          | 'unknown') ?? 'unknown',
      warranty_expiry_date: null,
      completed_repairs_count:
        typeof evalMeta.completed_repairs_count === 'number'
          ? evalMeta.completed_repairs_count
          : 0,
      eligible_for_replacement_4_3: false,
      out_of_warranty_fee_inr: null,
      late_delivery_eligible_6_4: false,
      cancellable_6_1: false,
      goodwill_eligible: Boolean(evalMeta.goodwill_eligible),
      goodwill_reason:
        typeof evalMeta.goodwill_reason === 'string' ? evalMeta.goodwill_reason : null,
      recommended_goodwill_inr: ticket.goodwill_amount_inr,
      goodwill_approver_role: ticket.goodwill_approver_role,
      sla_target_hours: ticket.sla_target_hours,
      policy_clauses_applied: ticket.policy_clauses_applied ?? [],
      policy_rule_version: ticket.policy_rule_version ?? '',
      rule_snapshot: {},
      risk_flags: Array.isArray(evalMeta.risk_flags)
        ? (evalMeta.risk_flags as ('none' | 'safety' | 'legal' | 'reputational' | 'embedded_instruction' | 'identity_or_fraud')[])
        : ['none'],
      policy_summary: typeof evalMeta.policy_summary === 'string' ? evalMeta.policy_summary : '',
    },
    knownOrderNumbers,
  });
}

export type SlaState =
  | 'Responded_OnTime'
  | 'Responded_Late'
  | 'Not_Required'
  | 'Breached'
  | 'At_Risk'
  | 'On_Track';

export interface CaseSlaStatus {
  state: SlaState;
  label: string;
  targetHours: number;
  elapsedHours: number;
  remainingHours: number;
}

export function computeCaseSla(
  ticket: Pick<
    TicketRecord,
    'received_at' | 'sla_target_hours' | 'first_response_at' | 'reply_delivery_status' | 'route' | 'status'
  >,
  asOfIso: string
): CaseSlaStatus {
  const targetHours = ticket.sla_target_hours || 24;
  const receivedMs = parseDateSafe(ticket.received_at)?.getTime() ?? Date.now();
  const asOfMs = parseDateSafe(asOfIso)?.getTime() ?? Date.now();

  if (ticket.route === 'NO_REPLY') {
    return {
      state: 'Not_Required',
      label: 'No reply (10.6)',
      targetHours,
      elapsedHours: Math.max(0, (asOfMs - receivedMs) / 3600000),
      remainingHours: targetHours,
    };
  }

  if (ticket.first_response_at || ticket.reply_delivery_status === 'Sent') {
    const respMs = parseDateSafe(ticket.first_response_at)?.getTime() ?? receivedMs;
    const responseHours = Math.max(0, (respMs - receivedMs) / 3600000);
    const onTime = responseHours <= targetHours;
    return {
      state: onTime ? 'Responded_OnTime' : 'Responded_Late',
      label: onTime ? 'Responded within SLA' : 'Responded after SLA',
      targetHours,
      elapsedHours: responseHours,
      remainingHours: targetHours - responseHours,
    };
  }

  const elapsedHours = Math.max(0, (asOfMs - receivedMs) / 3600000);
  const remainingHours = targetHours - elapsedHours;
  const atRiskThreshold = Math.max(1, targetHours * 0.25);

  if (remainingHours < 0) {
    return {
      state: 'Breached',
      label: `Overdue by ${Math.abs(remainingHours).toFixed(1)}h`,
      targetHours,
      elapsedHours,
      remainingHours,
    };
  }

  if (remainingHours <= atRiskThreshold) {
    return {
      state: 'At_Risk',
      label: `${remainingHours.toFixed(1)}h left`,
      targetHours,
      elapsedHours,
      remainingHours,
    };
  }

  return {
    state: 'On_Track',
    label: `${remainingHours.toFixed(1)}h left`,
    targetHours,
    elapsedHours,
    remainingHours,
  };
}
