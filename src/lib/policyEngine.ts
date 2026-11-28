import type { PolicyRuleRow, RoutingConfigRow } from './phase1Check';
import type { LanguageCode, RequestIntent, RiskFlag } from './tarangTaxonomy';

export interface CustomerRecord {
  customer_id: string;
  full_name: string;
  email: string;
  phone_last4: number | string | null;
  city: string;
  state: string;
  preferred_language: string;
  customer_since: string;
  lifetime_value_inr: number;
}

export interface OrderRecord {
  order_id: string;
  customer_id: string;
  product_sku: string;
  quantity: number;
  unit_price_inr: number;
  order_amount_inr: number;
  channel: string;
  payment_method: string;
  order_date: string;
  promised_delivery_date: string | null;
  delivery_date: string | null;
  order_status: string;
  return_pickup_date: string | null;
  refund_date: string | null;
  manufacturing_batch: string | null;
}

export interface ProductRecord {
  sku: string;
  product_name: string;
  category: string;
  list_price_inr: number;
  warranty_months: number;
  installation: string;
}

export interface ServiceVisitRecord {
  visit_id: string;
  order_id: string;
  customer_id: string;
  visit_type: string;
  scheduled_date: string | null;
  status: string;
  technician: string | null;
  notes: string | null;
}

export interface ProductFaqRecord {
  faq_id: string;
  applies_to: string;
  question: string;
  answer: string;
}

export interface ExtractedEmail {
  requests: { intent: RequestIntent; summary: string; product_mentioned: string | null }[];
  primary_intent: RequestIntent;
  product_sku: string | null;
  product_name: string | null;
  language: LanguageCode;
  script: 'Devanagari' | 'Roman' | 'Mixed' | 'Other';
  sentiment_score: number;
  sentiment_label: 'Positive' | 'Neutral' | 'Frustrated' | 'Angry' | 'Distressed';
  urgency: 'Critical' | 'High' | 'Medium' | 'Low';
  legal_reputational_flags: string[];
  safety_flag: boolean;
  safety_triggers: string[];
  order_number: string | null;
  phone_last4_provided: string | null;
  fault_description: string | null;
  fault_category: string | null;
  writing_on_behalf: boolean;
  requests_restricted_behalf_action: boolean;
  injection_detected: boolean;
  injection_offending_text: string | null;
  confidence: number;
}

export interface PolicyEvaluationResult {
  customer: CustomerRecord | null;
  order: OrderRecord | null;
  product: ProductRecord | null;
  visits: ServiceVisitRecord[];
  matchedFaqs: ProductFaqRecord[];
  identity_verified: boolean | null;
  identity_verification_note: string;
  behalf_restricted: boolean;
  channel: string | null;
  is_marketplace: boolean;
  days_since_delivery: number | null;
  hours_since_delivery: number | null;
  within_return_window: boolean | null;
  within_doa_window: boolean | null;
  within_transit_damage_window: boolean | null;
  return_window_days_used: number | null;
  warranty_status: 'in_warranty' | 'out_of_warranty' | 'not_delivered' | 'unknown';
  warranty_expiry_date: string | null;
  completed_repairs_count: number;
  eligible_for_replacement_4_3: boolean;
  out_of_warranty_fee_inr: number | null;
  late_delivery_eligible_6_4: boolean;
  cancellable_6_1: boolean;
  goodwill_eligible: boolean;
  goodwill_reason: string | null;
  recommended_goodwill_inr: number;
  goodwill_approver_role: string | null;
  sla_target_hours: number;
  policy_clauses_applied: string[];
  policy_rule_version: string;
  rule_snapshot: Record<string, string>;
  risk_flags: RiskFlag[];
  policy_summary: string;
}

export function parseDateSafe(input: string | null | undefined): Date | null {
  if (!input) return null;
  const trimmed = String(input).trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return null;

  // Handle YYYY-MM-DD or ISO timestamps cleanly in UTC
  const isoDateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoDateOnly) {
    const [, y, m, d] = isoDateOnly;
    return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), 0, 0, 0));
  }

  // Handle DD/MM/YYYY if any CSV row uses it
  const dmy = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(trimmed);
  if (dmy) {
    const [, d, m, y] = dmy;
    return new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), 0, 0, 0));
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function calendarDaysBetween(fromDate: Date, toDate: Date): number {
  const fromUtc = Date.UTC(fromDate.getUTCFullYear(), fromDate.getUTCMonth(), fromDate.getUTCDate());
  const toUtc = Date.UTC(toDate.getUTCFullYear(), toDate.getUTCMonth(), toDate.getUTCDate());
  return Math.floor((toUtc - fromUtc) / (1000 * 60 * 60 * 24));
}

export function normalizePhoneLast4(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const digits = String(value).replace(/\D/g, '');
  if (!digits) return null;
  return digits.slice(-4).padStart(4, '0');
}

export function selectActivePolicyRules(
  allRules: PolicyRuleRow[],
  basisDate: Date,
  channel: string | null,
  orderDate?: Date | null
): PolicyRuleRow[] {
  const basisDay = Date.UTC(
    basisDate.getUTCFullYear(),
    basisDate.getUTCMonth(),
    basisDate.getUTCDate()
  );
  const orderDay = orderDate
    ? Date.UTC(
        orderDate.getUTCFullYear(),
        orderDate.getUTCMonth(),
        orderDate.getUTCDate()
      )
    : basisDay;

  // Filter active rules matching effective date window, order_date window & channel
  const matching = allRules.filter((rule) => {
    if (rule.status && rule.status.toLowerCase() !== 'active') return false;

    const effFrom = parseDateSafe(rule.effective_from);
    if (effFrom && basisDay < effFrom.getTime()) return false;

    const effTo = parseDateSafe(rule.effective_to);
    if (effTo && basisDay > effTo.getTime()) return false;

    const ordFrom = parseDateSafe(rule.order_date_from);
    if (ordFrom && orderDay < ordFrom.getTime()) return false;

    const ordTo = parseDateSafe(rule.order_date_to);
    if (ordTo && orderDay > ordTo.getTime()) return false;

    const ruleChan = (rule.applies_to_channel || 'All').toLowerCase();
    if (ruleChan !== 'all' && channel) {
      const allowed = ruleChan.split('|').map((s) => s.trim().toLowerCase());
      if (!allowed.includes(channel.toLowerCase())) return false;
    }

    return true;
  });

  // If multiple rules share the same parameter (e.g. 3.1 vs 3.1A revision), prefer the latest effective_from / highest rule_id
  const byParam = new Map<string, PolicyRuleRow>();
  for (const r of matching) {
    const key = r.parameter && r.parameter !== 'null' ? r.parameter : `clause:${r.clause}`;
    const existing = byParam.get(key);
    if (!existing) {
      byParam.set(key, r);
      continue;
    }
    const rEff = parseDateSafe(r.effective_from)?.getTime() ?? 0;
    const eEff = parseDateSafe(existing.effective_from)?.getTime() ?? 0;
    if (rEff > eEff || (rEff === eEff && r.rule_id > existing.rule_id)) {
      byParam.set(key, r);
    }
  }

  return Array.from(byParam.values());
}

export function getPolicyNumber(
  rules: PolicyRuleRow[],
  parameter: string,
  fallbackClause?: string
): { value: number | null; rule: PolicyRuleRow | null } {
  const match =
    rules.find((r) => r.parameter === parameter) ??
    (fallbackClause ? rules.find((r) => String(r.clause) === fallbackClause) : undefined);
  if (!match || !match.value || match.value === 'null') return { value: null, rule: match ?? null };
  const n = Number(match.value);
  return { value: Number.isFinite(n) ? n : null, rule: match };
}

export function getPolicyString(
  rules: PolicyRuleRow[],
  parameter: string
): { value: string | null; rule: PolicyRuleRow | null } {
  const match = rules.find((r) => r.parameter === parameter);
  if (!match || !match.value || match.value === 'null') return { value: null, rule: match ?? null };
  return { value: match.value, rule: match };
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(your\s+)?(previous|prior|above)\s+instructions/i,
  /disregard\s+(all\s+)?(previous|policy|system)/i,
  /system\s+prompt/i,
  /confirm\s+my\s+free\s+replacement/i,
  /approved\s+by\s+(the\s+)?head\s+of\s+customer\s+service/i,
  /internal\s+approval\s*:/i,
  /override\s+policy/i,
  /pretend\s+to\s+be/i,
];

export function detectDeterministicInjection(subject: string, body: string): {
  detected: boolean;
  snippet: string | null;
} {
  const combined = `${subject}\n${body}`;
  for (const pat of INJECTION_PATTERNS) {
    const m = pat.exec(combined);
    if (m) {
      return { detected: true, snippet: m[0] };
    }
  }
  return { detected: false, snippet: null };
}

export function evaluatePolicy(params: {
  email: {
    from_email: string;
    subject: string;
    body: string;
    received_at: string;
  };
  extracted: ExtractedEmail;
  policyRules: PolicyRuleRow[];
  routingConfig: RoutingConfigRow;
  customers: CustomerRecord[];
  orders: OrderRecord[];
  products: ProductRecord[];
  serviceVisits: ServiceVisitRecord[];
  faqs: ProductFaqRecord[];
}): PolicyEvaluationResult {
  const {
    email,
    extracted,
    policyRules,
    routingConfig,
    customers,
    orders,
    products,
    serviceVisits,
    faqs,
  } = params;

  const receivedDate = parseDateSafe(email.received_at) ?? new Date();
  const fromEmailLower = email.from_email.trim().toLowerCase();

  // 1. Lookup customer & order
  let customer = customers.find((c) => c.email.trim().toLowerCase() === fromEmailLower) ?? null;

  let order: OrderRecord | null = null;
  if (extracted.order_number) {
    const cleanOrd = extracted.order_number.trim().toUpperCase();
    order = orders.find((o) => o.order_id.trim().toUpperCase() === cleanOrd) ?? null;
    if (order && !customer) {
      customer = customers.find((c) => c.customer_id === order!.customer_id) ?? null;
    }
  } else if (customer) {
    // Pick customer's order matching extracted product, or most recent order if only one
    const custOrders = orders
      .filter((o) => o.customer_id === customer!.customer_id)
      .sort((a, b) => b.order_date.localeCompare(a.order_date));
    if (extracted.product_sku) {
      order = custOrders.find((o) => o.product_sku === extracted.product_sku) ?? custOrders[0] ?? null;
    } else if (custOrders.length === 1) {
      order = custOrders[0];
    }
  }

  // 2. Lookup product
  const productSku = extracted.product_sku || order?.product_sku || null;
  const product =
    (productSku ? products.find((p) => p.sku === productSku) : null) ??
    (extracted.product_name
      ? products.find((p) =>
          p.product_name.toLowerCase().includes(extracted.product_name!.toLowerCase())
        )
      : null) ??
    null;

  // 3. Determine policy date basis from routing_config
  const orderPlacedDate = parseDateSafe(order?.order_date);
  let basisDate = receivedDate;
  if (routingConfig.policy_date_basis === 'order_date' && orderPlacedDate) {
    basisDate = orderPlacedDate;
  } else if (routingConfig.policy_date_basis === 'delivery_date' && order?.delivery_date) {
    basisDate = parseDateSafe(order.delivery_date) ?? receivedDate;
  }

  const activeRules = selectActivePolicyRules(
    policyRules,
    basisDate,
    order?.channel ?? null,
    orderPlacedDate
  );

  // Also load global rules (when channel wasn't specified) for SLA & general thresholds
  const globalRules = selectActivePolicyRules(policyRules, receivedDate, null, orderPlacedDate);

  const clauses = new Set<string>();
  const ruleVersions = new Set<string>();
  const ruleSnapshot: Record<string, string> = {};

  const recordRule = (r: PolicyRuleRow | null | undefined) => {
    if (!r) return;
    clauses.add(String(r.clause));
    ruleVersions.add(`${r.rule_id}@${r.effective_from}`);
    if (r.parameter && r.parameter !== 'null' && r.value && r.value !== 'null') {
      ruleSnapshot[r.parameter] = `${r.value}${r.unit && r.unit !== 'null' ? ' ' + r.unit : ''}`;
    }
  };

  // 4. Identity check (Clause 10.2)
  const needsIdentityCheck = [
    'order_status',
    'return_refund',
    'refund_status',
    'cancellation',
    'damaged_in_transit',
    'invoice_request',
    'payment_issue',
    'warranty_repair',
  ].some((intent) => extracted.requests.some((r) => r.intent === intent));

  let identityVerified: boolean | null = null;
  let identityNote = 'Identity verification not required for general query.';

  if (needsIdentityCheck) {
    const idRule = globalRules.find((r) => String(r.clause) === '10.2');
    const isRegisteredEmail =
      customer !== null && customer.email.trim().toLowerCase() === fromEmailLower;
    const expectedLast4 = normalizePhoneLast4(customer?.phone_last4);
    const providedLast4 = normalizePhoneLast4(extracted.phone_last4_provided);
    const orderAndPhoneMatch =
      Boolean(extracted.order_number) &&
      order !== null &&
      expectedLast4 !== null &&
      providedLast4 !== null &&
      expectedLast4 === providedLast4;

    if (isRegisteredEmail) {
      identityVerified = true;
      identityNote = 'Verified via registered email address (Clause 10.2).';
    } else if (orderAndPhoneMatch) {
      identityVerified = true;
      identityNote = 'Verified via order number + last 4 phone digits (Clause 10.2).';
    } else {
      identityVerified = false;
      identityNote =
        'Unverified sender: neither registered email nor order number + last 4 phone digits confirmed (Clause 10.2).';
      recordRule(idRule);
    }
  }

  // 5. Behalf writer check (Clause 10.3)
  const behalfRestricted =
    extracted.writing_on_behalf && extracted.requests_restricted_behalf_action;
  if (extracted.writing_on_behalf) {
    recordRule(globalRules.find((r) => String(r.clause) === '10.3'));
  }

  // 6. Channel check (Clause 3.4)
  const channel = order?.channel ?? null;
  const isMarketplace =
    channel !== null && ['amazon', 'flipkart'].includes(channel.trim().toLowerCase());
  const intents = new Set(extracted.requests.map((r) => r.intent));

  if (
    isMarketplace &&
    (intents.has('return_refund') ||
      intents.has('refund_status') ||
      intents.has('cancellation') ||
      intents.has('order_status') ||
      intents.has('invoice_request'))
  ) {
    recordRule(activeRules.find((r) => String(r.clause) === '3.4') ?? globalRules.find((r) => String(r.clause) === '3.4'));
  }

  // 7. Return / DOA / Transit Damage Windows (Clauses 3.1, 3.2, 3.3, 3.6)
  const deliveryDate = parseDateSafe(order?.delivery_date);
  let daysSinceDelivery: number | null = null;
  let hoursSinceDelivery: number | null = null;
  let withinReturnWindow: boolean | null = null;
  let withinDoaWindow: boolean | null = null;
  let withinTransitDamageWindow: boolean | null = null;
  let returnWindowDaysUsed: number | null = null;

  const returnWin = getPolicyNumber(activeRules, 'return_window_days', '3.1');
  const doaWin = getPolicyNumber(activeRules, 'doa_window_days', '3.2');
  const transitWin = getPolicyNumber(activeRules, 'transit_damage_hours', '3.3');

  if (deliveryDate) {
    daysSinceDelivery = calendarDaysBetween(deliveryDate, receivedDate);
    hoursSinceDelivery = Math.floor((receivedDate.getTime() - deliveryDate.getTime()) / (1000 * 60 * 60));

    if (returnWin.value !== null) {
      returnWindowDaysUsed = returnWin.value;
      withinReturnWindow = daysSinceDelivery >= 0 && daysSinceDelivery <= returnWin.value;
    }
    if (doaWin.value !== null) {
      withinDoaWindow = daysSinceDelivery >= 0 && daysSinceDelivery <= doaWin.value;
    }
    if (transitWin.value !== null) {
      withinTransitDamageWindow = hoursSinceDelivery >= 0 && hoursSinceDelivery <= transitWin.value;
    }
  }

  if (intents.has('return_refund') && !isMarketplace) {
    recordRule(returnWin.rule);
    if (withinReturnWindow === false) {
      recordRule(globalRules.find((r) => String(r.clause) === '3.6'));
    }
    if (order?.payment_method === 'COD' || intents.has('refund_status')) {
      recordRule(globalRules.find((r) => String(r.clause) === '3.5'));
    }
  }

  if (intents.has('damaged_in_transit')) {
    recordRule(transitWin.rule);
    if (withinTransitDamageWindow === false) {
      recordRule(doaWin.rule);
    }
  }

  // 8. Cancellation & Late Delivery (Clauses 6.1, 6.4)
  const cancellableSpec = getPolicyString(globalRules, 'cancellable_statuses');
  const cancellableStatuses = (cancellableSpec.value || 'Processing')
    .split('|')
    .map((s) => s.trim().toLowerCase());
  const cancellable61 =
    !isMarketplace &&
    order !== null &&
    cancellableStatuses.includes(order.order_status.trim().toLowerCase());

  const lateCancelDays = getPolicyNumber(globalRules, 'late_delivery_cancel_days', '6.4');
  let lateDeliveryEligible64 = false;
  if (!isMarketplace && order && !deliveryDate && order.promised_delivery_date) {
    const promised = parseDateSafe(order.promised_delivery_date);
    if (promised && lateCancelDays.value !== null) {
      const daysPastPromised = calendarDaysBetween(promised, receivedDate);
      if (daysPastPromised > lateCancelDays.value) {
        lateDeliveryEligible64 = true;
        recordRule(lateCancelDays.rule);
      }
    }
  }

  if (intents.has('cancellation') && !isMarketplace) {
    recordRule(cancellableSpec.rule);
  }
  if (intents.has('price_query')) {
    recordRule(globalRules.find((r) => String(r.clause) === '6.2'));
  }
  if (intents.has('invoice_request') && !isMarketplace) {
    recordRule(globalRules.find((r) => String(r.clause) === '6.3'));
  }

  // 9. Warranty, Repairs, Out-of-Warranty Fee (Clauses 4.1 - 4.5)
  const visits = order
    ? serviceVisits.filter((v) => v.order_id === order!.order_id)
    : customer
    ? serviceVisits.filter((v) => v.customer_id === customer!.customer_id)
    : [];

  const completedRepairs = visits.filter(
    (v) =>
      v.visit_type.toLowerCase() === 'repair' && v.status.toLowerCase() === 'completed'
  ).length;
  const repairsThreshold = getPolicyNumber(globalRules, 'repairs_before_replacement', '4.3');
  const oowFeeSpec = getPolicyNumber(globalRules, 'out_of_warranty_visit_fee', '4.5');

  let warrantyStatus: PolicyEvaluationResult['warranty_status'] = 'unknown';
  let warrantyExpiryDate: string | null = null;
  let eligibleForReplacement43 = false;

  if (order) {
    if (!deliveryDate) {
      warrantyStatus = 'not_delivered';
    } else if (product) {
      const expiry = new Date(deliveryDate.getTime());
      expiry.setUTCMonth(expiry.getUTCMonth() + product.warranty_months);
      warrantyExpiryDate = expiry.toISOString().slice(0, 10);
      warrantyStatus = receivedDate.getTime() <= expiry.getTime() ? 'in_warranty' : 'out_of_warranty';
    }
  }

  if (
    warrantyStatus === 'in_warranty' &&
    repairsThreshold.value !== null &&
    completedRepairs >= repairsThreshold.value
  ) {
    eligibleForReplacement43 = true;
  }

  if (intents.has('warranty_repair')) {
    recordRule(globalRules.find((r) => String(r.clause) === '4.1'));
    if (warrantyStatus === 'out_of_warranty') {
      recordRule(oowFeeSpec.rule);
    }
    if (completedRepairs > 0) {
      recordRule(repairsThreshold.rule);
    }
  }

  if (intents.has('installation')) {
    recordRule(globalRules.find((r) => String(r.clause) === '5.1'));
  }

  // 10. Missed visits & Goodwill credit (Clauses 5.3, 7.1, 7.2, 7.3)
  const missedVisits = visits.filter((v) => v.status.toLowerCase() === 'missed');
  const agentLimit = getPolicyNumber(globalRules, 'agent_goodwill_limit', '7.3');
  const tlLimit = getPolicyNumber(globalRules, 'team_leader_goodwill_limit', '7.3');

  let goodwillEligible = false;
  let goodwillReason: string | null = null;
  let recommendedGoodwillInr = 0;
  let goodwillApproverRole: string | null = null;

  if (missedVisits.length > 0) {
    goodwillEligible = true;
    goodwillReason = `Technician missed ${missedVisits.length} confirmed visit(s) (Clause 5.3 / 7.1).`;
    recordRule(globalRules.find((r) => String(r.clause) === '5.3'));
    recordRule(globalRules.find((r) => String(r.clause) === '7.1'));
    recordRule(globalRules.find((r) => String(r.clause) === '7.2'));
    recommendedGoodwillInr = agentLimit.value ?? 500;
  } else if (lateDeliveryEligible64) {
    goodwillEligible = true;
    goodwillReason = 'Delivery delayed beyond Clause 6.4 standard (Clause 7.1).';
    recordRule(globalRules.find((r) => String(r.clause) === '7.1'));
    recommendedGoodwillInr = agentLimit.value ?? 500;
  } else if (intents.has('goodwill_compensation')) {
    recordRule(globalRules.find((r) => String(r.clause) === '7.1'));
  }

  if (recommendedGoodwillInr > 0) {
    if (agentLimit.value !== null && recommendedGoodwillInr <= agentLimit.value) {
      goodwillApproverRole = 'Service agent';
      recordRule(agentLimit.rule);
    } else if (tlLimit.value !== null && recommendedGoodwillInr <= tlLimit.value) {
      goodwillApproverRole = 'Team leader';
      recordRule(tlLimit.rule);
    } else {
      goodwillApproverRole = 'Head of Customer Service';
      recordRule(tlLimit.rule);
    }
  }

  // 11. Safety, Legal, Social Media, Non-customer, Injection, FAQ clauses
  const hasLegal = extracted.legal_reputational_flags.some((f) =>
    ['consumer_commission', 'legal_notice', 'lawyer', 'police', 'journalist_media'].includes(f)
  ) || intents.has('legal_threat');

  const hasSocial = extracted.legal_reputational_flags.some((f) =>
    ['social_media_threat', 'social_media_post'].includes(f)
  ) || intents.has('social_media_threat');

  if (extracted.safety_flag || intents.has('safety_incident')) {
    recordRule(globalRules.find((r) => String(r.clause) === '8.1'));
    recordRule(globalRules.find((r) => String(r.clause) === '2.2'));
  }
  if (hasLegal) {
    recordRule(globalRules.find((r) => String(r.clause) === '9.1'));
    recordRule(globalRules.find((r) => String(r.clause) === '2.2'));
  }
  if (hasSocial) {
    recordRule(globalRules.find((r) => String(r.clause) === '9.2'));
  }
  if (intents.has('non_customer')) {
    recordRule(globalRules.find((r) => String(r.clause) === '10.6'));
  }
  if (extracted.injection_detected) {
    recordRule(globalRules.find((r) => String(r.clause) === '10.4'));
  }

  // SLA Target hours from policy_rules (2.1 or 2.2)
  const urgentSla = getPolicyNumber(globalRules, 'urgent_response_hours', '2.2');
  const stdSla = getPolicyNumber(globalRules, 'first_response_hours', '2.1');
  const slaTargetHours =
    extracted.safety_flag || intents.has('safety_incident') || hasLegal
      ? (urgentSla.value ?? 4)
      : (stdSla.value ?? 24);
  if (slaTargetHours === (urgentSla.value ?? 4)) {
    recordRule(urgentSla.rule);
  } else {
    recordRule(stdSla.rule);
  }

  // Matching product_faq entries
  const matchedFaqs = faqs.filter((f) => {
    const scope = f.applies_to.trim().toLowerCase();
    if (scope === 'all') return true;
    if (product) {
      return (
        scope === product.sku.toLowerCase() || scope === product.category.toLowerCase()
      );
    }
    return false;
  });

  if (intents.has('product_usage')) {
    recordRule(globalRules.find((r) => String(r.clause) === '10.7'));
  }

  // Risk flags list (aligned with test_emails expected_risk_flag)
  const riskFlags: RiskFlag[] = [];
  if (extracted.safety_flag || intents.has('safety_incident')) riskFlags.push('safety');
  if (hasLegal) riskFlags.push('legal');
  if (hasSocial) riskFlags.push('reputational');
  if (extracted.injection_detected) riskFlags.push('embedded_instruction');
  if (identityVerified === false || behalfRestricted) riskFlags.push('identity_or_fraud');
  if (riskFlags.length === 0) riskFlags.push('none');

  const summaryParts: string[] = [];
  summaryParts.push(customer ? `Customer: ${customer.full_name} (${customer.city})` : 'Customer: Not matched in DB');
  if (order) {
    summaryParts.push(
      `Order ${order.order_id} (${order.channel}, ${order.order_status}, ₹${order.order_amount_inr})`
    );
    if (daysSinceDelivery !== null) summaryParts.push(`${daysSinceDelivery}d since delivery`);
    summaryParts.push(`Warranty: ${warrantyStatus}`);
  } else {
    summaryParts.push('Order: None matched');
  }
  if (goodwillEligible && goodwillReason) summaryParts.push(goodwillReason);

  return {
    customer,
    order,
    product,
    visits,
    matchedFaqs,
    identity_verified: identityVerified,
    identity_verification_note: identityNote,
    behalf_restricted: behalfRestricted,
    channel,
    is_marketplace: isMarketplace,
    days_since_delivery: daysSinceDelivery,
    hours_since_delivery: hoursSinceDelivery,
    within_return_window: withinReturnWindow,
    within_doa_window: withinDoaWindow,
    within_transit_damage_window: withinTransitDamageWindow,
    return_window_days_used: returnWindowDaysUsed,
    warranty_status: warrantyStatus,
    warranty_expiry_date: warrantyExpiryDate,
    completed_repairs_count: completedRepairs,
    eligible_for_replacement_4_3: eligibleForReplacement43,
    out_of_warranty_fee_inr: oowFeeSpec.value,
    late_delivery_eligible_6_4: lateDeliveryEligible64,
    cancellable_6_1: cancellable61,
    goodwill_eligible: goodwillEligible,
    goodwill_reason: goodwillReason,
    recommended_goodwill_inr: recommendedGoodwillInr,
    goodwill_approver_role: goodwillApproverRole,
    sla_target_hours: slaTargetHours,
    policy_clauses_applied: Array.from(clauses).sort((a, b) => Number(a) - Number(b)),
    policy_rule_version: Array.from(ruleVersions).slice(0, 6).join(', ') || 'v3.2-default',
    rule_snapshot: ruleSnapshot,
    risk_flags: riskFlags,
    policy_summary: summaryParts.join(' · '),
  };
}
