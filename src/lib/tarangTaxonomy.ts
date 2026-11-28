export const REQUEST_INTENTS = [
  'product_usage',
  'order_status',
  'return_refund',
  'refund_status',
  'cancellation',
  'damaged_in_transit',
  'warranty_repair',
  'installation',
  'invoice_request',
  'price_query',
  'payment_issue',
  'goodwill_compensation',
  'safety_incident',
  'legal_threat',
  'social_media_threat',
  'feedback',
  'non_customer',
  'other',
] as const;

export type RequestIntent = (typeof REQUEST_INTENTS)[number];

export const LANGUAGE_CODES = ['en', 'hi', 'hinglish', 'mr'] as const;
export type LanguageCode = (typeof LANGUAGE_CODES)[number];

export const RISK_FLAGS = [
  'none',
  'safety',
  'legal',
  'reputational',
  'embedded_instruction',
  'identity_or_fraud',
] as const;
export type RiskFlag = (typeof RISK_FLAGS)[number];

export const ROUTE_CODES = [
  'AUTO_SEND',
  'AGENT_REVIEW',
  'ESCALATE_SERVICE',
  'ESCALATE_FINANCE',
  'ESCALATE_LEGAL_COMMS',
  'ESCALATE_QUALITY_SAFETY',
  'NO_REPLY',
] as const;
export type RouteCode = (typeof ROUTE_CODES)[number];

export const ROUTE_DESCRIPTIONS: Record<RouteCode, string> = {
  AUTO_SEND: 'The reply can be sent without a person reviewing it',
  AGENT_REVIEW: 'A customer service agent reviews or handles the case',
  ESCALATE_SERVICE: 'Service Operations must act (visit, repair, installation, replacement)',
  ESCALATE_FINANCE: 'Finance must act (refund, payment problem)',
  ESCALATE_LEGAL_COMMS: 'Legal and Communications must handle the case',
  ESCALATE_QUALITY_SAFETY: 'Quality and Safety must handle the case',
  NO_REPLY: 'Not a customer matter; forward without a customer service reply',
};
