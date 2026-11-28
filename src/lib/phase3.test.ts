import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCaseSla,
  evaluateRoleAuthority,
  readGoodwillLimits,
  validateHumanEditedReply,
  type TicketRecord,
} from './workbenchRules';
import { detectEmergingPatterns } from './patternDetector';
import type { DecisionRightRow, PolicyRuleRow, RoutingConfigRow } from './phase1Check';
import type { OrderRecord, ProductRecord } from './policyEngine';

const RULES: PolicyRuleRow[] = [
  { rule_id: 'R27', clause: 7.3, section: 'Goodwill', rule_name: 'Agent limit', rule_text: '', parameter: 'agent_goodwill_limit', value: '500', unit: 'INR', applies_to_channel: 'All', order_date_from: null, order_date_to: null, effective_from: '2026-04-01', effective_to: null, status: 'Active' },
  { rule_id: 'R28', clause: 7.3, section: 'Goodwill', rule_name: 'TL limit', rule_text: '', parameter: 'team_leader_goodwill_limit', value: '2000', unit: 'INR', applies_to_channel: 'All', order_date_from: null, order_date_to: null, effective_from: '2026-04-01', effective_to: null, status: 'Active' },
];

const DR: DecisionRightRow[] = [
  { decision_key: 'return_outside_window', decision_label: 'Exception', tier: 'PERSON_DECIDES', approver_role: 'Head of Customer Service', handbook_clause: '3.6', notes: null },
  { decision_key: 'safety_incident', decision_label: 'Safety', tier: 'PERSON_DECIDES', approver_role: 'Quality and Safety', handbook_clause: '8.1', notes: null },
  { decision_key: 'return_within_window', decision_label: 'Return', tier: 'AI_RECOMMENDS_PERSON_APPROVES', approver_role: 'Service agent', handbook_clause: '3.1', notes: null },
];

const RC: RoutingConfigRow = {
  config_id: 'default',
  auto_send_min_confidence: 0.85,
  agent_hold_min_confidence: 0.6,
  policy_date_basis: 'delivery_date',
  simulated_as_of: '2026-11-18T12:00:00Z',
  quality_watch_window_days: 14,
  quality_watch_threshold: 3,
};

function makeTicket(overrides: Partial<TicketRecord>): TicketRecord {
  return {
    ticket_id: 't-1',
    ticket_code: 'TKT-001',
    email_id: 'IB-001',
    requests: [{ intent: 'return_refund', summary: 'Return', product_mentioned: 'TAF-CR4' }],
    primary_request_type: 'return_refund',
    product_sku: 'TAF-CR4',
    product_name: 'AirCrisp 4L Air Fryer',
    language: 'en',
    script: 'Roman',
    sentiment_score: -0.3,
    sentiment_label: 'Frustrated',
    urgency: 'Medium',
    legal_reputational_flags: [],
    safety_flag: false,
    safety_triggers: [],
    order_number: 'TH-1001',
    customer_id: 'CUST-1',
    fault_description: 'Overheating',
    fault_category: 'overheating',
    writing_on_behalf: false,
    identity_verified: true,
    identity_verification_note: 'Verified',
    injection_detected: false,
    injection_offending_text: null,
    confidence: 0.92,
    policy_clauses_applied: ['3.1'],
    policy_rule_version: 'R05@2026-04-01',
    policy_evaluation: { is_marketplace: false },
    route: 'AGENT_REVIEW',
    decision_key: 'return_within_window',
    goodwill_amount_inr: 0,
    goodwill_approver_role: null,
    draft_reply: 'We can assist with your return.',
    final_reply: null,
    reply_delivery_status: 'Pending approval',
    validator_passed: true,
    validator_reasons: [],
    status: 'In progress',
    handled_by: 'Service agent',
    approved_by: null,
    received_at: '2026-11-16T06:00:00Z',
    sla_target_hours: 24,
    first_response_at: null,
    ...overrides,
  };
}

test('Clause 3.6 exception can only be approved by Head of Customer Service', () => {
  const t = makeTicket({
    decision_key: 'return_outside_window',
    policy_clauses_applied: ['3.6'],
    handled_by: 'Head of Customer Service',
    status: 'Escalated',
  });

  const agentAuth = evaluateRoleAuthority({
    actingRole: 'Service agent',
    ticket: t,
    decisionRights: DR,
    policyRules: RULES,
  });
  assert.equal(agentAuth.canApproveReply, false);

  const tlAuth = evaluateRoleAuthority({
    actingRole: 'Team leader',
    ticket: t,
    decisionRights: DR,
    policyRules: RULES,
  });
  assert.equal(tlAuth.canApproveReply, false);

  const headAuth = evaluateRoleAuthority({
    actingRole: 'Head of Customer Service',
    ticket: t,
    decisionRights: DR,
    policyRules: RULES,
  });
  assert.equal(headAuth.canApproveReply, true);
});

test('Goodwill voucher limits are read dynamically from policy_rules', () => {
  const limits = readGoodwillLimits(RULES);
  assert.equal(limits.agentLimit, 500);
  assert.equal(limits.teamLeaderLimit, 2000);

  const updatedRules = RULES.map((r) =>
    r.parameter === 'agent_goodwill_limit' ? { ...r, value: '750' } : r
  );
  const newLimits = readGoodwillLimits(updatedRules);
  assert.equal(newLimits.agentLimit, 750);
});

test('Clause 2.4 blocks marking Resolved if reply is not Sent yet', () => {
  const t = makeTicket({ reply_delivery_status: 'Pending approval' });
  const auth = evaluateRoleAuthority({
    actingRole: 'Service agent',
    ticket: t,
    decisionRights: DR,
    policyRules: RULES,
  });
  const resBefore = auth.canMarkResolved('question_answered_in_full');
  assert.equal(resBefore.allowed, false);

  const tSent = makeTicket({ reply_delivery_status: 'Sent', first_response_at: '2026-11-16T08:00:00Z' });
  const authSent = evaluateRoleAuthority({
    actingRole: 'Service agent',
    ticket: tSent,
    decisionRights: DR,
    policyRules: RULES,
  });
  const resAfter = authSent.canMarkResolved('question_answered_in_full');
  assert.equal(resAfter.allowed, true);
});

test('Human edited reply still runs through Draft Validator (blocks 8.1 safety compensation)', () => {
  const t = makeTicket({
    route: 'ESCALATE_QUALITY_SAFETY',
    decision_key: 'safety_incident',
    safety_flag: true,
    policy_clauses_applied: ['8.1', '2.2'],
  });
  const val = validateHumanEditedReply({
    editedReply: 'Please stop using the appliance and switch it off at the socket. We will give you a ₹500 voucher.',
    ticket: t,
    knownOrderNumbers: ['TH-1001'],
  });
  assert.equal(val.passed, false);
});

test('Quality Watch (Clause 8.2) & Batch Spike detect 3+ complaints in 14 days', () => {
  const products: ProductRecord[] = [
    { sku: 'TAF-CR45P', product_name: 'AirCrisp Pro 4.5L', category: 'Air fryer', list_price_inr: 6499, warranty_months: 12, installation: 'Not needed' },
  ];
  const orders: OrderRecord[] = [
    { order_id: 'TH-1', customer_id: 'C1', product_sku: 'TAF-CR45P', quantity: 1, unit_price_inr: 6499, order_amount_inr: 6499, channel: 'Website', payment_method: 'UPI', order_date: '2026-11-01', promised_delivery_date: '2026-11-05', delivery_date: '2026-11-05', order_status: 'Delivered', return_pickup_date: null, refund_date: null, manufacturing_batch: 'BATCH-X9' },
    { order_id: 'TH-2', customer_id: 'C2', product_sku: 'TAF-CR45P', quantity: 1, unit_price_inr: 6499, order_amount_inr: 6499, channel: 'Amazon', payment_method: 'Card', order_date: '2026-11-02', promised_delivery_date: '2026-11-06', delivery_date: '2026-11-06', order_status: 'Delivered', return_pickup_date: null, refund_date: null, manufacturing_batch: 'BATCH-X9' },
    { order_id: 'TH-3', customer_id: 'C3', product_sku: 'TAF-CR45P', quantity: 1, unit_price_inr: 6499, order_amount_inr: 6499, channel: 'Flipkart', payment_method: 'UPI', order_date: '2026-11-03', promised_delivery_date: '2026-11-07', delivery_date: '2026-11-07', order_status: 'Delivered', return_pickup_date: null, refund_date: null, manufacturing_batch: 'BATCH-X9' },
  ];
  const tickets: TicketRecord[] = [
    makeTicket({ ticket_id: '1', ticket_code: 'TKT-1', email_id: 'IB-10', order_number: 'TH-1', product_sku: 'TAF-CR45P', product_name: 'AirCrisp Pro 4.5L', fault_category: 'overheating', received_at: '2026-11-16T08:00:00Z' }),
    makeTicket({ ticket_id: '2', ticket_code: 'TKT-2', email_id: 'IB-11', order_number: 'TH-2', product_sku: 'TAF-CR45P', product_name: 'AirCrisp Pro 4.5L', fault_category: 'overheating', received_at: '2026-11-17T08:00:00Z' }),
    makeTicket({ ticket_id: '3', ticket_code: 'TKT-3', email_id: 'IB-12', order_number: 'TH-3', product_sku: 'TAF-CR45P', product_name: 'AirCrisp Pro 4.5L', fault_category: 'overheating', received_at: '2026-11-18T08:00:00Z' }),
  ];

  const patterns = detectEmergingPatterns({
    tickets,
    orders,
    products,
    customers: [],
    serviceVisits: [],
    routingConfig: RC,
    asOfIso: RC.simulated_as_of,
  });

  assert.ok(patterns.some((p) => p.alert_type === 'quality_watch_8_2' && p.ticket_count === 3));
  assert.ok(patterns.some((p) => p.alert_type === 'manufacturing_batch_spike' && p.manufacturing_batch === 'BATCH-X9'));
});

test('SLA risk calculator distinguishes 4h breached vs 24h on-track', () => {
  const urgentTicket = makeTicket({ sla_target_hours: 4, received_at: '2026-11-18T06:00:00Z' });
  const sla1 = computeCaseSla(urgentTicket, '2026-11-18T12:00:00Z');
  assert.equal(sla1.state, 'Breached');

  const stdTicket = makeTicket({ sla_target_hours: 24, received_at: '2026-11-18T06:00:00Z' });
  const sla2 = computeCaseSla(stdTicket, '2026-11-18T12:00:00Z');
  assert.equal(sla2.state, 'On_Track');
});

test('Stage 3a unsupervised detector catches cross-product fault clusters and regional concentrations', () => {
  const products: ProductRecord[] = [
    { sku: 'SKU-A', product_name: 'Model A', category: 'Purifier', list_price_inr: 12000, warranty_months: 12, installation: 'Included' },
    { sku: 'SKU-B', product_name: 'Model B', category: 'Purifier', list_price_inr: 15000, warranty_months: 12, installation: 'Included' },
  ];
  const customers = [
    { customer_id: 'C1', full_name: 'One', email: '1@x.com', phone_last4: 1111, city: 'Jaipur', state: 'RJ', preferred_language: 'en', customer_since: '2025-01-01', lifetime_value_inr: 12000 },
    { customer_id: 'C2', full_name: 'Two', email: '2@x.com', phone_last4: 2222, city: 'Jaipur', state: 'RJ', preferred_language: 'en', customer_since: '2025-01-01', lifetime_value_inr: 12000 },
    { customer_id: 'C3', full_name: 'Three', email: '3@x.com', phone_last4: 3333, city: 'Jaipur', state: 'RJ', preferred_language: 'en', customer_since: '2025-01-01', lifetime_value_inr: 12000 },
    { customer_id: 'C4', full_name: 'Four', email: '4@x.com', phone_last4: 4444, city: 'Jaipur', state: 'RJ', preferred_language: 'en', customer_since: '2025-01-01', lifetime_value_inr: 12000 },
  ];
  const tickets: TicketRecord[] = [
    makeTicket({ ticket_id: 'u1', ticket_code: 'T1', email_id: 'IB-21', customer_id: 'C1', product_sku: 'SKU-A', product_name: 'Model A', fault_category: 'taste_or_smell', received_at: '2026-11-17T08:00:00Z' }),
    makeTicket({ ticket_id: 'u2', ticket_code: 'T2', email_id: 'IB-22', customer_id: 'C2', product_sku: 'SKU-B', product_name: 'Model B', fault_category: 'taste_or_smell', received_at: '2026-11-17T09:00:00Z' }),
    makeTicket({ ticket_id: 'u3', ticket_code: 'T3', email_id: 'IB-23', customer_id: 'C3', product_sku: 'SKU-A', product_name: 'Model A', fault_category: 'taste_or_smell', received_at: '2026-11-18T08:00:00Z' }),
    makeTicket({ ticket_id: 'u4', ticket_code: 'T4', email_id: 'IB-24', customer_id: 'C4', product_sku: 'SKU-B', product_name: 'Model B', fault_category: 'taste_or_smell', received_at: '2026-11-18T10:00:00Z' }),
  ];

  const patterns = detectEmergingPatterns({
    tickets,
    orders: [],
    products,
    customers,
    serviceVisits: [],
    routingConfig: RC,
    asOfIso: RC.simulated_as_of,
  });

  assert.ok(patterns.some((p) => p.alert_type === 'cross_product_fault_cluster' && p.fault_category === 'taste_or_smell'));
  assert.ok(patterns.some((p) => p.alert_type === 'regional_service_cluster' && p.title.includes('Jaipur')));
});

