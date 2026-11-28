import type { RoutingConfigRow } from './phase1Check';
import {
  parseDateSafe,
  type CustomerRecord,
  type OrderRecord,
  type ProductRecord,
  type ServiceVisitRecord,
} from './policyEngine';
import type { TicketRecord } from './workbenchRules';

export interface PatternAlertRow {
  alert_id: string;
  alert_type: string;
  product_sku: string | null;
  product_name: string | null;
  fault_category: string | null;
  ticket_count: number;
  window_days: number;
  sample_ticket_ids: string[];
  manufacturing_batch: string | null;
  status: string;
  summary: string;
  created_at: string;
}

export interface DetectedPattern {
  signature: string;
  alert_type: string;
  product_sku: string | null;
  product_name: string | null;
  fault_category: string | null;
  ticket_count: number;
  window_days: number;
  sample_ticket_ids: string[];
  sample_ticket_codes: string[];
  email_ids: string[];
  manufacturing_batch: string | null;
  severity: 'Critical' | 'High' | 'Medium';
  clause_ref: string;
  title: string;
  summary: string;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'not', 'but', 'are', 'was',
  'were', 'your', 'our', 'please', 'tarang', 'product', 'order', 'issue', 'problem', 'hai',
  'nahi', 'kar', 'ke', 'ki', 'ka', 'se', 'me', 'ko', 'ho', 'toh', 'aur', 'bhi', 'using',
  'after', 'days', 'when', 'customer', 'reported', 'appliance', 'new', 'very',
  'aircrisp', 'aquapure', 'powergrind', 'breezelite', 'fryer', 'purifier', 'mixer',
  'grinder', 'ceiling', 'digital', 'premium', 'bldc', '1200mm', '750w', '1000w',
  'return', 'refund', 'want', 'wants', 'bought', 'purchased', 'delivered',
]);

function extractTopicTerms(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
}

export function detectEmergingPatterns(params: {
  tickets: TicketRecord[];
  orders: OrderRecord[];
  products: ProductRecord[];
  customers: CustomerRecord[];
  serviceVisits: ServiceVisitRecord[];
  routingConfig: RoutingConfigRow;
  asOfIso?: string | null;
}): DetectedPattern[] {
  const {
    tickets,
    orders,
    products,
    customers,
    serviceVisits,
    routingConfig,
    asOfIso,
  } = params;

  const customerTickets = tickets.filter((t) => t.route !== 'NO_REPLY' && t.primary_request_type !== 'non_customer');
  if (customerTickets.length === 0) return [];

  const windowDays = routingConfig.quality_watch_window_days || 14;
  const threshold = routingConfig.quality_watch_threshold || 3;

  // Reference end date: simulated_as_of or latest ticket timestamp
  const maxTicketMs = customerTickets.reduce((max, t) => {
    const ms = parseDateSafe(t.received_at)?.getTime() ?? 0;
    return ms > max ? ms : max;
  }, 0);
  const refEndMs = (asOfIso ? parseDateSafe(asOfIso)?.getTime() : null) ?? maxTicketMs;
  const windowStartMs = refEndMs - windowDays * 24 * 60 * 60 * 1000;

  const recentTickets = customerTickets.filter((t) => {
    const ms = parseDateSafe(t.received_at)?.getTime() ?? 0;
    return ms >= windowStartMs && ms <= refEndMs + 24 * 60 * 60 * 1000;
  });

  const orderById = new Map(orders.map((o) => [o.order_id.toUpperCase(), o]));
  const productBySku = new Map(products.map((p) => [p.sku, p]));
  const customerById = new Map(customers.map((c) => [c.customer_id, c]));

  const patterns: DetectedPattern[] = [];
  const seenSignatures = new Set<string>();

  // 1. Handbook Clause 8.2 Quality Watch: 3+ same-fault complaints on same product within 14 days
  const byProductFault = new Map<string, TicketRecord[]>();
  for (const t of recentTickets) {
    if (!t.product_sku || !t.fault_category) continue;
    const key = `${t.product_sku}::${t.fault_category}`;
    const list = byProductFault.get(key) ?? [];
    list.push(t);
    byProductFault.set(key, list);
  }

  for (const [key, group] of byProductFault.entries()) {
    if (group.length >= threshold) {
      const [sku, fault] = key.split('::');
      const prodName = group[0].product_name || productBySku.get(sku)?.product_name || sku;
      const hasSafety = group.some((t) => t.safety_flag);
      const signature = `qw:${sku}:${fault}`;
      seenSignatures.add(signature);
      patterns.push({
        signature,
        alert_type: 'quality_watch_8_2',
        product_sku: sku,
        product_name: prodName,
        fault_category: fault,
        ticket_count: group.length,
        window_days: windowDays,
        sample_ticket_ids: group.map((t) => t.ticket_id).slice(0, 8),
        sample_ticket_codes: group.map((t) => t.ticket_code).slice(0, 8),
        email_ids: group.map((t) => t.email_id),
        manufacturing_batch: null,
        severity: hasSafety ? 'Critical' : 'High',
        clause_ref: '8.2',
        title: `Quality Watch (8.2): ${prodName} — ${fault.replace(/_/g, ' ')}`,
        summary: `${group.length} complaints reporting "${fault.replace(/_/g, ' ')}" on ${prodName} (${sku}) within ${windowDays} days (${group.map((g) => g.email_id).join(', ')}). Must be reported to Quality & Safety under Clause 8.2.`,
      });
    }
  }

  // 2. Manufacturing Batch Defect Spike (joins tickets -> orders.manufacturing_batch)
  const byBatch = new Map<string, TicketRecord[]>();
  for (const t of customerTickets) {
    if (!t.order_number) continue;
    const ord = orderById.get(t.order_number.toUpperCase());
    const batch = ord?.manufacturing_batch;
    if (!batch || batch === 'null') continue;
    // Count defect/fault/safety/return complaints tied to a manufacturing batch
    const isDefectOrReturn =
      Boolean(t.fault_category) ||
      t.safety_flag ||
      ['warranty_repair', 'return_refund', 'damaged_in_transit', 'safety_incident'].includes(
        t.primary_request_type || ''
      );
    if (!isDefectOrReturn) continue;
    const list = byBatch.get(batch) ?? [];
    list.push(t);
    byBatch.set(batch, list);
  }

  for (const [batch, group] of byBatch.entries()) {
    const hasSafety = group.some((t) => t.safety_flag);
    if (group.length >= threshold || (hasSafety && group.length >= 2)) {
      const skus = Array.from(new Set(group.map((t) => t.product_sku).filter(Boolean)));
      const faults = Array.from(new Set(group.map((t) => t.fault_category).filter(Boolean)));
      const sku = skus[0] ?? null;
      const prodName = sku ? (productBySku.get(sku)?.product_name ?? sku) : null;
      const signature = `batch:${batch}`;
      seenSignatures.add(signature);
      patterns.push({
        signature,
        alert_type: 'manufacturing_batch_spike',
        product_sku: sku,
        product_name: prodName,
        fault_category: faults[0] ?? null,
        ticket_count: group.length,
        window_days: windowDays,
        sample_ticket_ids: group.map((t) => t.ticket_id).slice(0, 8),
        sample_ticket_codes: group.map((t) => t.ticket_code).slice(0, 8),
        email_ids: group.map((t) => t.email_id),
        manufacturing_batch: batch,
        severity: hasSafety ? 'Critical' : 'High',
        clause_ref: '8.2',
        title: `Manufacturing Batch Spike: ${batch}${prodName ? ` (${prodName})` : ''}`,
        summary: `${group.length} defect/return cases trace back to manufacturing batch ${batch} (${group.map((g) => g.email_id).join(', ')}).${faults.length ? ` Faults: ${faults.join(', ')}.` : ''}`,
      });
    }
  }

  // 3. Emerging Unrecognised Pattern (Stage 3a):
  //    a) Product-level surge in the newest wave of emails or across "other"/unclassified faults
  const bySkuTotal = new Map<string, TicketRecord[]>();
  for (const t of recentTickets) {
    if (!t.product_sku) continue;
    const isComplaint =
      (t.sentiment_score !== null && t.sentiment_score < 0) ||
      t.safety_flag ||
      ['warranty_repair', 'return_refund', 'damaged_in_transit', 'safety_incident', 'installation'].includes(
        t.primary_request_type || ''
      );
    if (!isComplaint) continue;
    const list = bySkuTotal.get(t.product_sku) ?? [];
    list.push(t);
    bySkuTotal.set(t.product_sku, list);
  }

  for (const [sku, group] of bySkuTotal.entries()) {
    if (group.length < threshold) continue;
    // Skip if already covered identically by a single fault cluster with same size
    const alreadyCoveredAll = patterns.some(
      (p) => p.product_sku === sku && p.ticket_count >= group.length
    );
    if (alreadyCoveredAll) continue;

    // Look for shared recurring keyword terms in fault_description or request summaries
    const termTicketSets = new Map<string, Set<string>>();
    for (const t of group) {
      const text = [
        t.fault_description || '',
        ...(t.requests || []).map((r) => r.summary || ''),
      ].join(' ');
      for (const term of new Set(extractTopicTerms(text))) {
        const set = termTicketSets.get(term) ?? new Set<string>();
        set.add(t.email_id);
        termTicketSets.set(term, set);
      }
    }
    const topTerms = Array.from(termTicketSets.entries())
      .filter(([, s]) => s.size >= threshold)
      .sort((a, b) => b[1].size - a[1].size)
      .slice(0, 3)
      .map(([term, s]) => `${term} (${s.size})`);

    if (topTerms.length > 0 || group.length >= threshold + 1) {
      const prodName = productBySku.get(sku)?.product_name ?? sku;
      const signature = `sku_surge:${sku}`;
      if (!seenSignatures.has(signature)) {
        seenSignatures.add(signature);
        patterns.push({
          signature,
          alert_type: 'emerging_product_cluster',
          product_sku: sku,
          product_name: prodName,
          fault_category: group.find((t) => t.fault_category)?.fault_category ?? null,
          ticket_count: group.length,
          window_days: windowDays,
          sample_ticket_ids: group.map((t) => t.ticket_id).slice(0, 8),
          sample_ticket_codes: group.map((t) => t.ticket_code).slice(0, 8),
          email_ids: group.map((t) => t.email_id),
          manufacturing_batch: null,
          severity: group.some((t) => t.safety_flag) ? 'Critical' : 'Medium',
          clause_ref: '8.2',
          title: `Emerging Product Cluster: ${prodName}`,
          summary: `${group.length} complaints/issues on ${prodName} (${sku}) within ${windowDays}d${topTerms.length ? ` sharing recurring themes: ${topTerms.join(', ')}` : ''}.`,
        });
      }
    }
  }

  // 4. Service Operations / City / Technician Pattern (e.g., missed visits, unauthorized fee collection 5.1)
  const missedVisitTickets = customerTickets.filter((t) => {
    const visits = t.order_number
      ? serviceVisits.filter((v) => v.order_id === t.order_number)
      : t.customer_id
      ? serviceVisits.filter((v) => v.customer_id === t.customer_id)
      : [];
    return (
      visits.some((v) => v.status.toLowerCase() === 'missed') ||
      t.fault_category === 'installation_or_visit_delay'
    );
  });

  if (missedVisitTickets.length >= threshold) {
    const cities = Array.from(
      new Set(
        missedVisitTickets
          .map((t) => (t.customer_id ? customerById.get(t.customer_id)?.city : null))
          .filter(Boolean)
      )
    );
    const signature = 'ops:missed_visits';
    if (!seenSignatures.has(signature)) {
      patterns.push({
        signature,
        alert_type: 'service_ops_pattern',
        product_sku: null,
        product_name: null,
        fault_category: 'installation_or_visit_delay',
        ticket_count: missedVisitTickets.length,
        window_days: windowDays,
        sample_ticket_ids: missedVisitTickets.map((t) => t.ticket_id).slice(0, 8),
        sample_ticket_codes: missedVisitTickets.map((t) => t.ticket_code).slice(0, 8),
        email_ids: missedVisitTickets.map((t) => t.email_id),
        manufacturing_batch: null,
        severity: 'Medium',
        clause_ref: '5.3',
        title: `Service Operations Pattern: Missed / Delayed Technician Visits`,
        summary: `${missedVisitTickets.length} cases involve missed or delayed technician visits${cities.length ? ` (${cities.join(', ')})` : ''}, triggering Clause 5.3 rescheduling and Clause 7.1 goodwill eligibility.`,
      });
    }
  }

  // 5. Cross-product fault category cluster (e.g., multiple products reporting taste_or_smell, error_code, water_leakage)
  const byFaultCat = new Map<string, TicketRecord[]>();
  for (const t of recentTickets) {
    if (!t.fault_category || t.fault_category === 'other') continue;
    const list = byFaultCat.get(t.fault_category) ?? [];
    list.push(t);
    byFaultCat.set(t.fault_category, list);
  }
  for (const [faultCat, group] of byFaultCat.entries()) {
    if (group.length < threshold) continue;
    const distinctSkus = new Set(group.map((t) => t.product_sku).filter(Boolean));
    if (distinctSkus.size < 2) continue; // single-SKU faults are already caught by Quality Watch 8.2
    const signature = `fault_cat:${faultCat}`;
    if (!seenSignatures.has(signature)) {
      seenSignatures.add(signature);
      patterns.push({
        signature,
        alert_type: 'cross_product_fault_cluster',
        product_sku: null,
        product_name: `${distinctSkus.size} models`,
        fault_category: faultCat,
        ticket_count: group.length,
        window_days: windowDays,
        sample_ticket_ids: group.map((t) => t.ticket_id).slice(0, 8),
        sample_ticket_codes: group.map((t) => t.ticket_code).slice(0, 8),
        email_ids: group.map((t) => t.email_id),
        manufacturing_batch: null,
        severity: group.some((t) => t.safety_flag) ? 'Critical' : 'High',
        clause_ref: '8.2',
        title: `Cross-Product Fault Cluster: ${faultCat.replace(/_/g, ' ')}`,
        summary: `${group.length} cases across ${distinctSkus.size} product models report "${faultCat.replace(/_/g, ' ')}" within ${windowDays} days (${group.map((g) => g.email_id).join(', ')}).`,
      });
    }
  }

  // 6. Regional / City or Technician Pattern (catches localized courier/installer anomalies)
  const byCityComplaint = new Map<string, TicketRecord[]>();
  for (const t of recentTickets) {
    if (!t.customer_id) continue;
    const city = customerById.get(t.customer_id)?.city;
    if (!city) continue;
    const isServiceOrDeliveryIssue =
      Boolean(t.fault_category) ||
      ['installation', 'damaged_in_transit', 'order_status', 'warranty_repair'].includes(
        t.primary_request_type || ''
      );
    if (!isServiceOrDeliveryIssue) continue;
    const list = byCityComplaint.get(city) ?? [];
    list.push(t);
    byCityComplaint.set(city, list);
  }
  for (const [city, group] of byCityComplaint.entries()) {
    if (group.length >= threshold + 1) {
      const signature = `city:${city.toLowerCase()}`;
      if (!seenSignatures.has(signature)) {
        seenSignatures.add(signature);
        patterns.push({
          signature,
          alert_type: 'regional_service_cluster',
          product_sku: null,
          product_name: null,
          fault_category: group.find((t) => t.fault_category)?.fault_category ?? null,
          ticket_count: group.length,
          window_days: windowDays,
          sample_ticket_ids: group.map((t) => t.ticket_id).slice(0, 8),
          sample_ticket_codes: group.map((t) => t.ticket_code).slice(0, 8),
          email_ids: group.map((t) => t.email_id),
          manufacturing_batch: null,
          severity: 'Medium',
          clause_ref: '5.2',
          title: `Regional Complaint Concentration: ${city}`,
          summary: `${group.length} service, delivery, or defect cases concentrated in ${city} (${group.map((g) => g.email_id).join(', ')}).`,
        });
      }
    }
  }

  // Sort Critical -> High -> Medium, then highest ticket_count
  const sevRank = { Critical: 0, High: 1, Medium: 2 };
  return patterns.sort(
    (a, b) => sevRank[a.severity] - sevRank[b.severity] || b.ticket_count - a.ticket_count
  );
}
