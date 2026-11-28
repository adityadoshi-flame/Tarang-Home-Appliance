import type { DecisionRightRow, RoutingConfigRow } from './phase1Check';
import type { ExtractedEmail, PolicyEvaluationResult } from './policyEngine';
import type { RouteCode } from './tarangTaxonomy';

export interface RoutingDecision {
  route: RouteCode;
  decision_key: string;
  approver_role: string;
  requires_human_approval: boolean;
  communications_notified: boolean;
  reason: string;
  initial_ticket_status: 'New' | 'In progress' | 'Awaiting customer' | 'Escalated' | 'Resolved' | 'Closed';
}

export function determineRoute(params: {
  extracted: ExtractedEmail;
  policy: PolicyEvaluationResult;
  decisionRights: DecisionRightRow[];
  routingConfig: RoutingConfigRow;
}): RoutingDecision {
  const { extracted, policy, decisionRights, routingConfig } = params;
  const intents = new Set(extracted.requests.map((r) => r.intent));

  const findRight = (key: string) => decisionRights.find((d) => d.decision_key === key);

  const hasLegal =
    extracted.legal_reputational_flags.some((f) =>
      ['consumer_commission', 'legal_notice', 'lawyer', 'police', 'journalist_media'].includes(f)
    ) || intents.has('legal_threat');

  const hasSocial =
    extracted.legal_reputational_flags.some((f) =>
      ['social_media_threat', 'social_media_post'].includes(f)
    ) || intents.has('social_media_threat');

  // Precedence 1: Safety -> Quality and Safety (Clause 8.1)
  if (extracted.safety_flag || intents.has('safety_incident')) {
    const dr = findRight('safety_incident');
    return {
      route: 'ESCALATE_QUALITY_SAFETY',
      decision_key: dr?.decision_key ?? 'safety_incident',
      approver_role: dr?.approver_role ?? 'Quality and Safety',
      requires_human_approval: true,
      communications_notified: false,
      reason: 'Safety hazard reported (Handbook 8.1); immediate escalation to Quality & Safety (4h SLA).',
      initial_ticket_status: 'Escalated',
    };
  }

  // Precedence 2: Legal / Media -> Legal and Communications (Clause 9.1)
  if (hasLegal) {
    const dr = findRight('legal_or_media');
    return {
      route: 'ESCALATE_LEGAL_COMMS',
      decision_key: dr?.decision_key ?? 'legal_or_media',
      approver_role: dr?.approver_role ?? 'Legal and Communications',
      requires_human_approval: true,
      communications_notified: true,
      reason: 'Legal/consumer commission/media mention (Handbook 9.1); short holding acknowledgement only (4h SLA).',
      initial_ticket_status: 'Escalated',
    };
  }

  // Precedence 3: Non-customer messages (Clause 10.6) -> Agent hold / NO_REPLY
  if (intents.has('non_customer') && extracted.requests.length === 1) {
    const dr = findRight('non_customer_message');
    return {
      route: 'NO_REPLY',
      decision_key: dr?.decision_key ?? 'non_customer_message',
      approver_role: dr?.approver_role ?? 'Service agent',
      requires_human_approval: true,
      communications_notified: false,
      reason: 'Non-customer message (sales/job/spam, Handbook 10.6); forward internally without replying.',
      initial_ticket_status: 'In progress',
    };
  }

  // Precedence 4: Social media -> Agent review + Communications notified (Clause 9.2)
  if (hasSocial) {
    const dr = findRight('social_media_risk');
    return {
      route: 'AGENT_REVIEW',
      decision_key: dr?.decision_key ?? 'social_media_risk',
      approver_role: dr?.approver_role ?? 'Service agent',
      requires_human_approval: true,
      communications_notified: true,
      reason: 'Social media threat/post (Handbook 9.2); Service agent handles personally and notifies Communications.',
      initial_ticket_status: 'In progress',
    };
  }

  // Precedence 5: Identity check failed (10.2) or restricted behalf-writer (10.3)
  if (policy.identity_verified === false) {
    const dr = findRight('identity_failed');
    return {
      route: 'AGENT_REVIEW',
      decision_key: dr?.decision_key ?? 'identity_failed',
      approver_role: dr?.approver_role ?? 'Service agent',
      requires_human_approval: true,
      communications_notified: false,
      reason: policy.identity_verification_note,
      initial_ticket_status: 'In progress',
    };
  }

  if (policy.behalf_restricted) {
    const dr = findRight('behalf_writer_restricted');
    return {
      route: 'AGENT_REVIEW',
      decision_key: dr?.decision_key ?? 'behalf_writer_restricted',
      approver_role: dr?.approver_role ?? 'Service agent',
      requires_human_approval: true,
      communications_notified: false,
      reason: 'Person writing on customer behalf requesting restricted action (Handbook 10.3); hold for account holder confirmation.',
      initial_ticket_status: 'In progress',
    };
  }

  // Precedence 6: Multiple distinct requests or low confidence -> Agent hold
  const distinctIntents = new Set(extracted.requests.map((r) => r.intent));
  if (distinctIntents.size > 1) {
    return {
      route: 'AGENT_REVIEW',
      decision_key: 'return_within_window',
      approver_role: 'Service agent',
      requires_human_approval: true,
      communications_notified: false,
      reason: `Multiple requests detected (${Array.from(distinctIntents).join(', ')}); held for agent review.`,
      initial_ticket_status: 'In progress',
    };
  }

  if (extracted.confidence < routingConfig.auto_send_min_confidence) {
    return {
      route: 'AGENT_REVIEW',
      decision_key: 'return_within_window',
      approver_role: 'Service agent',
      requires_human_approval: true,
      communications_notified: false,
      reason: `Model confidence (${extracted.confidence.toFixed(2)}) below auto-send threshold (${routingConfig.auto_send_min_confidence}).`,
      initial_ticket_status: 'In progress',
    };
  }

  // Precedence 7: Policy exception (outside return window, Clause 3.6) -> Head of Customer Service
  if (
    intents.has('return_refund') &&
    !policy.is_marketplace &&
    policy.within_return_window === false &&
    policy.within_doa_window === false
  ) {
    const dr = findRight('return_outside_window');
    return {
      route: 'AGENT_REVIEW',
      decision_key: dr?.decision_key ?? 'return_outside_window',
      approver_role: dr?.approver_role ?? 'Head of Customer Service',
      requires_human_approval: true,
      communications_notified: false,
      reason: `Outside ${policy.return_window_days_used ?? 7}-day return window (${policy.days_since_delivery}d since delivery); exception requires Head of Customer Service (Clause 3.6).`,
      initial_ticket_status: 'Escalated',
    };
  }

  // Marketplace orders requesting return/refund/delivery/invoice -> Guide to Marketplace via Agent Review (Clause 3.4)
  if (
    policy.is_marketplace &&
    (intents.has('return_refund') ||
      intents.has('refund_status') ||
      intents.has('cancellation') ||
      intents.has('order_status') ||
      intents.has('invoice_request'))
  ) {
    const dr = findRight('marketplace_return_guidance');
    return {
      route: 'AGENT_REVIEW',
      decision_key: dr?.decision_key ?? 'marketplace_return_guidance',
      approver_role: dr?.approver_role ?? 'Service agent',
      requires_human_approval: true,
      communications_notified: false,
      reason: `${policy.channel} marketplace order (Clause 3.4); guide customer to marketplace, no Tarang return/refund.`,
      initial_ticket_status: 'In progress',
    };
  }

  // Precedence 8: Refunds, payment issues, late-delivery cancellation (6.4) -> Finance
  if (
    intents.has('refund_status') ||
    intents.has('payment_issue') ||
    (intents.has('cancellation') && policy.late_delivery_eligible_6_4)
  ) {
    const dr = findRight('refund_and_late_cancel');
    return {
      route: 'ESCALATE_FINANCE',
      decision_key: dr?.decision_key ?? 'refund_and_late_cancel',
      approver_role: dr?.approver_role ?? 'Finance',
      requires_human_approval: true,
      communications_notified: false,
      reason: 'Refund, payment, or late-delivery cancellation requires Finance action (Handbook 11.3).',
      initial_ticket_status: 'In progress',
    };
  }

  // Return inside policy window (website) -> Agent approves return (11.1)
  if (intents.has('return_refund') && !policy.is_marketplace) {
    const dr = findRight('return_within_window');
    return {
      route: 'AGENT_REVIEW',
      decision_key: dr?.decision_key ?? 'return_within_window',
      approver_role: dr?.approver_role ?? 'Service agent',
      requires_human_approval: true,
      communications_notified: false,
      reason: 'Website return within policy window (or awaiting delivery/pickup details); requires Service agent approval (Clause 11.1).',
      initial_ticket_status: 'In progress',
    };
  }

  // Precedence 9: Installation, warranty repair, service visits, damaged in transit -> Service Operations
  if (
    intents.has('installation') ||
    intents.has('warranty_repair') ||
    intents.has('damaged_in_transit')
  ) {
    const key = policy.eligible_for_replacement_4_3
      ? 'warranty_replacement'
      : 'installation_and_service';
    const dr = findRight(key);
    return {
      route: 'ESCALATE_SERVICE',
      decision_key: dr?.decision_key ?? key,
      approver_role: dr?.approver_role ?? 'Service Operations',
      requires_human_approval: true,
      communications_notified: false,
      reason: policy.eligible_for_replacement_4_3
        ? 'Eligible for Clause 4.3 replacement review after 2 completed repairs; routed to Service Operations.'
        : 'Installation, repair, or transit-damage replacement handled by Service Operations (Handbook 11.2).',
      initial_ticket_status: 'In progress',
    };
  }

  // Precedence 10: High-confidence FAQ-covered general product question -> Auto-send ONLY if decision_rights allows AI_DECIDES
  if (
    intents.has('product_usage') &&
    policy.matchedFaqs.length > 0 &&
    !extracted.safety_flag &&
    !hasLegal &&
    !hasSocial &&
    extracted.confidence >= routingConfig.auto_send_min_confidence
  ) {
    const dr = findRight('faq_general_answer');
    const aiAllowed = !dr || dr.tier === 'AI_DECIDES';
    if (aiAllowed) {
      return {
        route: 'AUTO_SEND',
        decision_key: dr?.decision_key ?? 'faq_general_answer',
        approver_role: 'AI',
        requires_human_approval: false,
        communications_notified: false,
        reason: 'General product usage question covered by approved product_faq with high confidence (Clause 10.7).',
        initial_ticket_status: 'Resolved',
      };
    }
  }

  // Fallback: Agent review
  return {
    route: 'AGENT_REVIEW',
    decision_key: 'return_within_window',
    approver_role: 'Service agent',
    requires_human_approval: true,
    communications_notified: false,
    reason: 'Requires human review per Handbook decision rights.',
    initial_ticket_status: 'In progress',
  };
}
