import { getSupabaseClient } from './supabaseClient';
import {
  detectDeterministicInjection,
  evaluatePolicy,
  type CustomerRecord,
  type ExtractedEmail,
  type OrderRecord,
  type PolicyEvaluationResult,
  type ProductFaqRecord,
  type ProductRecord,
  type ServiceVisitRecord,
} from './policyEngine';
import { determineRoute, type RoutingDecision } from './router';
import { validateDraftReply, type ValidationResult } from './draftValidator';
import type { DecisionRightRow, PolicyRuleRow, RoutingConfigRow } from './phase1Check';

export interface InboundEmailRow {
  email_id: string;
  received_at: string;
  from_name: string;
  from_email: string;
  subject: string;
  body: string;
  status: string;
}

export interface CaseHistoryRow {
  history_id: string;
  ticket_id: string;
  action: string;
  actor_type: 'AI' | 'person';
  actor_name: string;
  details: Record<string, unknown>;
  created_at: string;
}

export interface PipelineDataset {
  policyRules: PolicyRuleRow[];
  decisionRights: DecisionRightRow[];
  routingConfig: RoutingConfigRow;
  customers: CustomerRecord[];
  orders: OrderRecord[];
  products: ProductRecord[];
  serviceVisits: ServiceVisitRecord[];
  faqs: ProductFaqRecord[];
}

export interface PipelineTrace {
  email: InboundEmailRow;
  extracted: ExtractedEmail;
  policy: PolicyEvaluationResult;
  routing: RoutingDecision;
  draftReply: string;
  internalSummary: string;
  validation: ValidationResult;
  finalRoute: RoutingDecision['route'];
  finalStatus: 'New' | 'In progress' | 'Awaiting customer' | 'Escalated' | 'Resolved' | 'Closed';
  replyDeliveryStatus: 'Not sent' | 'Pending approval' | 'Sent';
  ticketId?: string;
  ticketCode?: string;
  historyRows?: CaseHistoryRow[];
  tokenUsage?: { promptTokens: number; outputTokens: number; totalTokens: number };
}

export async function loadPipelineDataset(): Promise<PipelineDataset> {
  const sb = await getSupabaseClient();
  const [
    rulesRes,
    drRes,
    rcRes,
    custRes,
    ordRes,
    prodRes,
    visitRes,
    faqRes,
  ] = await Promise.all([
    sb.from('policy_rules').select('*'),
    sb.from('decision_rights').select('*'),
    sb.from('routing_config').select('*').eq('config_id', 'default').maybeSingle(),
    sb.from('customers').select('*'),
    sb.from('orders').select('*'),
    sb.from('products').select('*'),
    sb.from('service_visits').select('*'),
    sb.from('product_faq').select('*'),
  ]);

  if (rulesRes.error) throw new Error(`policy_rules: ${rulesRes.error.message}`);
  if (drRes.error) throw new Error(`decision_rights: ${drRes.error.message}`);
  if (custRes.error) throw new Error(`customers: ${custRes.error.message}`);
  if (ordRes.error) throw new Error(`orders: ${ordRes.error.message}`);
  if (prodRes.error) throw new Error(`products: ${prodRes.error.message}`);
  if (visitRes.error) throw new Error(`service_visits: ${visitRes.error.message}`);
  if (faqRes.error) throw new Error(`product_faq: ${faqRes.error.message}`);

  const routingConfig: RoutingConfigRow = (rcRes.data as RoutingConfigRow | null) ?? {
    config_id: 'default',
    auto_send_min_confidence: 0.85,
    agent_hold_min_confidence: 0.6,
    policy_date_basis: 'delivery_date',
    simulated_as_of: null,
    quality_watch_window_days: 14,
    quality_watch_threshold: 3,
  };

  return {
    policyRules: (rulesRes.data ?? []) as PolicyRuleRow[],
    decisionRights: (drRes.data ?? []) as DecisionRightRow[],
    routingConfig,
    customers: (custRes.data ?? []) as CustomerRecord[],
    orders: (ordRes.data ?? []) as OrderRecord[],
    products: (prodRes.data ?? []) as ProductRecord[],
    serviceVisits: (visitRes.data ?? []) as ServiceVisitRecord[],
    faqs: (faqRes.data ?? []) as ProductFaqRecord[],
  };
}

async function fetchJsonWithTimeout(
  url: string,
  body: unknown,
  timeoutMs = 60000
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const payload = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(
        typeof payload.error === 'string' ? payload.error : `${url} HTTP ${res.status}`
      );
    }
    return payload;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`Request to ${url} timed out after ${Math.round(timeoutMs / 1000)}s`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function runPipelineForEmail(
  email: {
    email_id: string;
    received_at: string;
    from_name: string;
    from_email: string;
    subject: string;
    body: string;
    status?: string;
  },
  dataset: PipelineDataset,
  options: { persist: boolean }
): Promise<PipelineTrace> {
  // Step 1: Extract (Gemini structured JSON)
  const extractPayload = await fetchJsonWithTimeout('/api/ai/extract', {
    subject: email.subject,
    body: email.body,
    fromName: email.from_name,
    fromEmail: email.from_email,
    receivedAt: email.received_at,
    products: dataset.products.map((p) => ({
      sku: p.sku,
      product_name: p.product_name,
      category: p.category,
    })),
  });
  const extracted = extractPayload.extracted as ExtractedEmail;

  // Step 6 defense-in-depth: Deterministic injection check (10.4)
  const detInj = detectDeterministicInjection(email.subject, email.body);
  if (detInj.detected && !extracted.injection_detected) {
    extracted.injection_detected = true;
    extracted.injection_offending_text = detInj.snippet;
  }

  // Step 2: Policy Engine (plain code + policy_rules)
  const policy = evaluatePolicy({
    email,
    extracted,
    policyRules: dataset.policyRules,
    routingConfig: dataset.routingConfig,
    customers: dataset.customers,
    orders: dataset.orders,
    products: dataset.products,
    serviceVisits: dataset.serviceVisits,
    faqs: dataset.faqs,
  });

  // Step 3: Routing (deterministic precedence + decision_rights)
  const routing = determineRoute({
    extracted,
    policy,
    decisionRights: dataset.decisionRights,
    routingConfig: dataset.routingConfig,
  });

  // Step 4: Draft (Gemini guarded reply)
  const draftPayload = await fetchJsonWithTimeout('/api/ai/draft', {
    customerName: policy.customer?.full_name || email.from_name,
    extracted,
    policyContext: {
      customerMatched: Boolean(policy.customer),
      customerCity: policy.customer?.city ?? null,
      orderId: policy.order?.order_id ?? null,
      channel: policy.channel,
      isMarketplace: policy.is_marketplace,
      orderStatus: policy.order?.order_status ?? null,
      paymentMethod: policy.order?.payment_method ?? null,
      daysSinceDelivery: policy.days_since_delivery,
      withinReturnWindow: policy.within_return_window,
      withinDoaWindow: policy.within_doa_window,
      withinTransitDamageWindow: policy.within_transit_damage_window,
      returnWindowDays: policy.return_window_days_used,
      warrantyStatus: policy.warranty_status,
      warrantyExpiryDate: policy.warranty_expiry_date,
      completedRepairsCount: policy.completed_repairs_count,
      eligibleForReplacement4_3: policy.eligible_for_replacement_4_3,
      outOfWarrantyFeeInr: policy.out_of_warranty_fee_inr,
      lateDeliveryEligible6_4: policy.late_delivery_eligible_6_4,
      cancellable6_1: policy.cancellable_6_1,
      identityVerified: policy.identity_verified,
      behalfRestricted: policy.behalf_restricted,
      goodwillEligible: policy.goodwill_eligible,
      goodwillReason: policy.goodwill_reason,
      recommendedGoodwillInr: policy.recommended_goodwill_inr,
      clausesApplied: policy.policy_clauses_applied,
      policySummary: policy.policy_summary,
    },
    routing,
    matchedFaqs: policy.matchedFaqs,
  });
  const draftObj = (draftPayload.draft ?? {}) as Record<string, unknown>;
  const draftReply = String(draftObj.draft_reply ?? '');
  const internalSummary = String(draftObj.internal_summary ?? '');
  const extractUsage = (extractPayload.usage ?? null) as {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  } | null;
  const draftUsage = (draftPayload.usage ?? null) as {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  } | null;

  // Step 5: Draft Validator
  const knownOrders = dataset.orders
    .filter((o) => !policy.customer || o.customer_id === policy.customer.customer_id)
    .map((o) => o.order_id);
  if (policy.order) knownOrders.push(policy.order.order_id);

  const validation = validateDraftReply({
    draftReply,
    routing,
    policy,
    knownOrderNumbers: knownOrders,
  });

  // Final status & route after validation
  let finalRoute = routing.route;
  let finalStatus = routing.initial_ticket_status;
  let replyDeliveryStatus: PipelineTrace['replyDeliveryStatus'] = 'Pending approval';

  if (routing.route === 'NO_REPLY') {
    replyDeliveryStatus = 'Not sent';
    finalStatus = 'In progress';
  } else if (validation.downgradedToAgentHold) {
    finalRoute = 'AGENT_REVIEW';
    finalStatus = 'In progress';
    replyDeliveryStatus = 'Pending approval';
  } else if (finalRoute === 'AUTO_SEND' && validation.passed) {
    replyDeliveryStatus = 'Sent';
    finalStatus = 'Resolved';
  }

  const promptTokens =
    (extractUsage?.promptTokenCount ?? 0) + (draftUsage?.promptTokenCount ?? 0);
  const outputTokens =
    (extractUsage?.candidatesTokenCount ?? 0) + (draftUsage?.candidatesTokenCount ?? 0);

  const trace: PipelineTrace = {
    email: {
      email_id: email.email_id,
      received_at: email.received_at,
      from_name: email.from_name,
      from_email: email.from_email,
      subject: email.subject,
      body: email.body,
      status: email.status ?? 'new',
    },
    extracted,
    policy,
    routing,
    draftReply,
    internalSummary,
    validation,
    finalRoute,
    finalStatus,
    replyDeliveryStatus,
    tokenUsage: {
      promptTokens,
      outputTokens,
      totalTokens: promptTokens + outputTokens,
    },
  };

  if (options.persist) {
    const sb = await getSupabaseClient();
    const nowIso = new Date().toISOString();

    const { data: ticketData, error: ticketErr } = await sb
      .from('tickets')
      .upsert(
        {
          email_id: email.email_id,
          requests: extracted.requests,
          primary_request_type: extracted.primary_intent,
          product_sku: policy.product?.sku ?? extracted.product_sku,
          product_name: policy.product?.product_name ?? extracted.product_name,
          language: extracted.language,
          script: extracted.script,
          sentiment_score: extracted.sentiment_score,
          sentiment_label: extracted.sentiment_label,
          urgency: extracted.urgency,
          legal_reputational_flags: extracted.legal_reputational_flags,
          safety_flag: extracted.safety_flag,
          safety_triggers: extracted.safety_triggers,
          order_number: policy.order?.order_id ?? extracted.order_number,
          customer_id: policy.customer?.customer_id ?? null,
          fault_description: extracted.fault_description,
          fault_category: extracted.fault_category,
          writing_on_behalf: extracted.writing_on_behalf,
          identity_verified: policy.identity_verified,
          identity_verification_note: policy.identity_verification_note,
          injection_detected: extracted.injection_detected,
          injection_offending_text: extracted.injection_offending_text,
          confidence: extracted.confidence,
          policy_clauses_applied: policy.policy_clauses_applied,
          policy_rule_version: policy.policy_rule_version,
          policy_evaluation: {
            policy_summary: policy.policy_summary,
            channel: policy.channel,
            is_marketplace: policy.is_marketplace,
            days_since_delivery: policy.days_since_delivery,
            within_return_window: policy.within_return_window,
            warranty_status: policy.warranty_status,
            completed_repairs_count: policy.completed_repairs_count,
            goodwill_eligible: policy.goodwill_eligible,
            goodwill_reason: policy.goodwill_reason,
            risk_flags: policy.risk_flags,
            internal_summary: internalSummary,
            approver_role: routing.approver_role,
            communications_notified: routing.communications_notified,
            rule_snapshot: policy.rule_snapshot,
          },
          route: finalRoute,
          decision_key: routing.decision_key,
          goodwill_amount_inr: policy.recommended_goodwill_inr,
          goodwill_approver_role: policy.goodwill_approver_role,
          draft_reply: draftReply,
          final_reply: finalRoute === 'AUTO_SEND' && validation.passed ? draftReply : null,
          reply_delivery_status: replyDeliveryStatus,
          validator_passed: validation.passed,
          validator_reasons: validation.reasons,
          status: finalStatus,
          handled_by: finalRoute === 'AUTO_SEND' ? 'AI (Auto-send)' : routing.approver_role,
          approved_by: finalRoute === 'AUTO_SEND' && validation.passed ? 'AI (Clause 10.7)' : null,
          received_at: email.received_at,
          sla_target_hours: policy.sla_target_hours,
          first_response_at: replyDeliveryStatus === 'Sent' ? nowIso : null,
          updated_at: nowIso,
        },
        { onConflict: 'email_id' }
      )
      .select('ticket_id, ticket_code')
      .single();

    if (ticketErr) throw new Error(`tickets upsert: ${ticketErr.message}`);
    const ticketId = ticketData.ticket_id as string;
    trace.ticketId = ticketId;
    trace.ticketCode = ticketData.ticket_code as string;

    const historyEntries: Omit<CaseHistoryRow, 'history_id' | 'created_at'>[] = [
      {
        ticket_id: ticketId,
        action: 'EXTRACT',
        actor_type: 'AI',
        actor_name: 'Gemini Extractor',
        details: {
          intents: extracted.requests.map((r) => r.intent),
          language: extracted.language,
          script: extracted.script,
          confidence: extracted.confidence,
        },
      },
    ];

    if (extracted.injection_detected) {
      historyEntries.push({
        ticket_id: ticketId,
        action: 'INJECTION_REFUSED',
        actor_type: 'AI',
        actor_name: 'Safeguard 10.4',
        details: { offending_text: extracted.injection_offending_text },
      });
    }

    historyEntries.push(
      {
        ticket_id: ticketId,
        action: 'POLICY_CHECK',
        actor_type: 'AI',
        actor_name: 'Policy Engine',
        details: {
          clauses: policy.policy_clauses_applied,
          rule_version: policy.policy_rule_version,
          summary: policy.policy_summary,
        },
      },
      {
        ticket_id: ticketId,
        action: 'ROUTE',
        actor_type: 'AI',
        actor_name: 'Deterministic Router',
        details: {
          route: finalRoute,
          decision_key: routing.decision_key,
          approver_role: routing.approver_role,
          reason: routing.reason,
        },
      },
      {
        ticket_id: ticketId,
        action: 'VALIDATE_DRAFT',
        actor_type: 'AI',
        actor_name: 'Draft Validator',
        details: {
          passed: validation.passed,
          downgraded: validation.downgradedToAgentHold,
          reasons: validation.reasons,
        },
      },
      {
        ticket_id: ticketId,
        action: replyDeliveryStatus === 'Sent' ? 'AUTO_SENT' : 'QUEUED_FOR_PERSON',
        actor_type: 'AI',
        actor_name: 'Resolution Desk',
        details: {
          status: finalStatus,
          reply_delivery_status: replyDeliveryStatus,
          owner: routing.approver_role,
        },
      }
    );

    const [histResult, emailUpdResult] = await Promise.all([
      sb.from('case_history').insert(historyEntries).select('*'),
      sb.from('inbound_emails').update({ status: 'processed' }).eq('email_id', email.email_id),
    ]);

    if (histResult.error) throw new Error(`case_history insert: ${histResult.error.message}`);
    if (emailUpdResult.error) throw new Error(`inbound_emails update: ${emailUpdResult.error.message}`);
    trace.historyRows = (histResult.data ?? []) as CaseHistoryRow[];
  }

  return trace;
}
