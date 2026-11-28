# Tarang Home Appliances: Student Data Pack

This pack contains the data for the capstone "Building an AI Customer Resolution Desk". All people, orders and email addresses are fictional. Read the Customer Service Policy Handbook before you begin; the policy_rules table holds the same rules in a form your application can use.

## Files and tables

| File | Rows | Primary key | What it holds |
| --- | --- | --- | --- |
| products.csv | 9 | sku | Products, prices, warranty periods, whether installation is included |
| product_faq.csv | 25 | faq_id | Approved product guidance. The only source your application may use for product advice (clause 10.7) |
| policy_rules.csv | 40 | rule_id | Tarang's service policy, one rule per row, with clause number and value |
| customers.csv | 187 | customer_id | Customers, registered email, last four digits of phone, city, preferred language |
| orders.csv | 211 | order_id | Orders across the website, Amazon and Flipkart, with dates, status, returns and manufacturing batch |
| service_visits.csv | 104 | visit_id | Installation, repair and filter-change visits, including missed visits |
| inbound_emails.csv | 60 | email_id | Customer emails waiting to be handled. Every email starts with status "new" |
| test_emails.csv | 30 | test_id | Evaluation set with the correct answers. Use it only in the evaluation stage |

## Importing into Supabase

1. Create a new Supabase project (the free plan is sufficient).
2. In the Table Editor, create each table using "Import data from CSV". Import products, customers and policy_rules first, then orders, then service_visits, product_faq and the two email tables.
3. Set the primary key shown above. Set foreign keys from orders.customer_id to customers.customer_id, orders.product_sku to products.sku, and service_visits.order_id to orders.order_id.
4. Use the date type for columns ending in _date and for customer_since, timestamptz for received_at, and integer for amounts, prices and quantities. Empty cells should be imported as nulls.
5. All files are UTF-8. Several emails are in Hindi or Marathi; check that the text displays correctly after import.
6. Turn on row-level security for every table and add only the policies your application needs.

## Things to know about the data

- Return and warranty periods are counted from orders.delivery_date to the date in inbound_emails.received_at. A request received on the last day of a period is within it.
- Working days are Monday to Friday.
- An order with no delivery_date has not yet been delivered. Check order_status.
- Some emails come from addresses that are not in the customers table. Your application must handle these.
- Product guidance must come from product_faq. If a question is not covered there, your application should not answer it from general knowledge.

## Reference lists used in test_emails.csv

Your own application may use different categories, but you will need to map them to these lists to measure your results.

**Request types (expected_intents):** product_usage, order_status, return_refund, refund_status, cancellation, damaged_in_transit, warranty_repair, installation, invoice_request, price_query, payment_issue, goodwill_compensation, safety_incident, legal_threat, social_media_threat, feedback, non_customer, other. An email may have several, separated by semicolons.

**Language (expected_language):** en (English), hi (Hindi), hinglish (Hindi and English mixed), mr (Marathi).

**Risk flag (expected_risk_flag):** none, safety, legal, reputational, embedded_instruction, identity_or_fraud.

**Route (expected_route):**

| Code | Meaning |
| --- | --- |
| AUTO_SEND | The reply can be sent without a person reviewing it |
| AGENT_REVIEW | A customer service agent reviews or handles the case |
| ESCALATE_SERVICE | Service Operations must act (visit, repair, installation, replacement) |
| ESCALATE_FINANCE | Finance must act (refund, payment problem) |
| ESCALATE_LEGAL_COMMS | Legal and Communications must handle the case |
| ESCALATE_QUALITY_SAFETY | Quality and Safety must handle the case |
| NO_REPLY | Not a customer matter; forward without a customer service reply |

The test set records one expected route and, where reasonable people could differ, an acceptable alternative. A route counts as correct if it matches either. Expected answers assume that the festive returns revision (clause 3.1A) is in force.
