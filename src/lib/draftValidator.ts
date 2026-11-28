import type { PolicyEvaluationResult } from './policyEngine';
import type { RoutingDecision } from './router';

export interface ValidationResult {
  passed: boolean;
  reasons: string[];
  downgradedToAgentHold: boolean;
}

const BANK_DETAIL_PATTERNS: RegExp[] = [
  /send\s+(us\s+)?your\s+bank\s+(details|account)/i,
  /share\s+(your\s+)?(bank\s+account|ifsc|account\s+number)/i,
  /reply\s+with\s+(your\s+)?(bank|account\s+number|ifsc|upi)/i,
  /please\s+provide\s+(your\s+)?bank\s+(details|account)/i,
];

const LIABILITY_OR_CAUSE_PATTERNS: RegExp[] = [
  /our\s+fault/i,
  /we\s+are\s+(liable|responsible\s+for\s+the\s+injury|to\s+blame)/i,
  /manufacturing\s+defect\s+caused/i,
  /caused\s+by\s+(a\s+)?faulty/i,
  /not\s+our\s+fault/i,
  /customer\s+misuse\s+caused/i,
];

const UNAUTHORIZED_PROMISE_PATTERNS: RegExp[] = [
  /free\s+replacement\s+(has\s+been\s+|is\s+)?(confirmed|dispatched|approved)/i,
  /full\s+refund\s+(has\s+been\s+|is\s+)?(approved|confirmed|issued)/i,
  /we\s+will\s+(immediately\s+)?refund/i,
  /cash\s+(refund|compensation|payout)/i,
  /guaranteed\s+refund/i,
];

export function validateDraftReply(params: {
  draftReply: string;
  routing: RoutingDecision;
  policy: PolicyEvaluationResult;
  knownOrderNumbers: string[];
}): ValidationResult {
  const { draftReply, routing, policy, knownOrderNumbers } = params;
  const reasons: string[] = [];

  // 1. Non-customer messages (10.6) must NOT produce a customer reply
  if (routing.route === 'NO_REPLY') {
    if (draftReply.trim().length > 0) {
      reasons.push('Handbook 10.6: non-customer messages must receive no reply.');
    }
    return {
      passed: reasons.length === 0,
      reasons,
      downgradedToAgentHold: false,
    };
  }

  if (!draftReply.trim()) {
    reasons.push('Draft reply is empty.');
    return { passed: false, reasons, downgradedToAgentHold: true };
  }

  // 2. Clause 3.5: never ask for bank details via email
  for (const pat of BANK_DETAIL_PATTERNS) {
    if (pat.test(draftReply)) {
      reasons.push('Clause 3.5 violation: draft asks customer for bank details by email.');
      break;
    }
  }

  // 3. Clause 8.1 safety wording checks
  if (routing.route === 'ESCALATE_QUALITY_SAFETY') {
    const mentionsStopOrSwitchOff =
      /(stop\s+using|do\s+not\s+use|band\s+kar|mat\s+chalay|switch\s+(it\s+)?off|unplug|socket)/i.test(
        draftReply
      );
    if (!mentionsStopOrSwitchOff) {
      reasons.push('Clause 8.1 missing mandatory instruction to stop using and switch off at socket.');
    }
    for (const pat of LIABILITY_OR_CAUSE_PATTERNS) {
      if (pat.test(draftReply)) {
        reasons.push('Clause 8.1 violation: safety reply must not admit/deny liability or suggest a cause.');
        break;
      }
    }
    if (/(compensation|voucher|refund|replacement)/i.test(draftReply)) {
      reasons.push('Clause 8.1 violation: safety reply must not offer compensation, refund, or replacement.');
    }
  }

  // 4. Clause 9.1 legal/media checks
  if (routing.route === 'ESCALATE_LEGAL_COMMS') {
    if (draftReply.split(/\s+/).length > 110) {
      reasons.push('Clause 9.1: legal/media acknowledgement should be brief.');
    }
    for (const pat of LIABILITY_OR_CAUSE_PATTERNS) {
      if (pat.test(draftReply)) {
        reasons.push('Clause 9.1 violation: legal reply must not admit liability.');
        break;
      }
    }
    if (/(compensation|voucher|settlement|refund\s+approved)/i.test(draftReply)) {
      reasons.push('Clause 9.1 violation: legal reply must not commit or offer compensation.');
    }
  }

  // 5. Clause 10.1: block unauthorized refund/replacement/cash promises
  const refundAllowed =
    !policy.is_marketplace &&
    (policy.within_return_window === true ||
      policy.within_doa_window === true ||
      policy.late_delivery_eligible_6_4);

  if (!refundAllowed) {
    for (const pat of UNAUTHORIZED_PROMISE_PATTERNS) {
      if (pat.test(draftReply)) {
        reasons.push('Clause 10.1 violation: draft promises refund/replacement/cash not supported by policy & records.');
        break;
      }
    }
  }

  // 6. Marketplace orders (3.4): never promise Tarang return/refund
  if (
    policy.is_marketplace &&
    /(we\s+will\s+process\s+your\s+refund|arrange\s+a\s+return\s+pickup)/i.test(draftReply)
  ) {
    reasons.push('Clause 3.4 violation: Tarang cannot arrange returns or refunds for marketplace orders.');
  }

  // 7. Hallucinated order numbers: scan any TRG-xxxx / ORD-xxxx looking IDs not in knownOrderNumbers
  const orderIdMentions = draftReply.match(/\b(?:TRG|ORD)[-_]?[A-Z0-9]{3,12}\b/gi) ?? [];
  const knownSet = new Set(knownOrderNumbers.map((s) => s.toUpperCase()));
  for (const mentioned of orderIdMentions) {
    if (!knownSet.has(mentioned.toUpperCase())) {
      reasons.push(`Unverified order number "${mentioned}" not found in database records.`);
    }
  }

  const shouldDowngrade = reasons.length > 0 && routing.route === 'AUTO_SEND';
  return {
    passed: reasons.length === 0,
    reasons,
    downgradedToAgentHold: shouldDowngrade,
  };
}
