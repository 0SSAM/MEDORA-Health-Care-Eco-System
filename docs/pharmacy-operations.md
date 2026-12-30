# Pharmacy operations — عمليات الصيدلية

Medora's primary focus is pharmacies of all types in Egypt, Saudi Arabia
and Oman. Migration `0070_pharmacy_completeness` plus the `pharmacyOps`
router and the **Pharmacy Operations / عمليات الصيدلية** workspace
(`/workspace/pharmacyOps`) implement the integrated pharmacy layer on top
of the unified dispensing transaction.

## Pharmacy types

Each branch has a pharmacy profile (`pharmacy_branch_profiles`) with one
of: independent, chain branch, hospital inpatient, hospital outpatient,
specialty, online, mail order, compounding, central fill, long-term care,
distributor, veterinary, or other. The profile also records country
(EG/SA/OM), currency and decimal places (EGP/SAR 2, OMR 3 baisa),
timezone, locale, services offered, license reference (masked/hash only),
and whether controlled dispensing, compounding, delivery, online orders,
ward supply and central fill are enabled. Country defaults are
configuration, not legal advice; local rules must be verified by the
pharmacy before use.

## Safety gates in dispensing

Every dispense path (POS, e-prescription, paper-prescription intake,
manual dispensing) runs the same transaction and now enforces:

- **Rx / restricted products** need prescription evidence, or a recorded
  pharmacist/manager/admin override reason. Cashiers cannot override.
- **Controlled / narcotic products** always need prescription evidence, an
  identified patient, and a witness user different from the dispenser.
  There is no override. Each issue/return writes a controlled-register
  entry with running balance in the same transaction.
- **Formulary**: non-formulary/removed products are blocked; restricted
  or prior-authorization products need a recorded reason.
- **Clinical screening** uses only rules the pharmacy itself entered and
  verified locally (allergy, interaction, duplicate therapy,
  contraindication, pregnancy, renal, hepatic). Medora ships no invented
  drug knowledge, schedules, prices or catalogs for EG/SA/OM. Major /
  contraindicated findings block unless a pharmacist records an override.
- **Batches**: explicit batches must be in scope, `available`, unexpired
  and have enough unreserved quantity. FEFO allocation excludes
  quarantined/recalled/expired/damaged batches and reserved quantity.
  Quarantined or recalled stock can never be dispensed.
- Stock movements (`pharmacy_stock_movements`), a dispensing-queue check
  with label payload, COGS journal lines (when every allocation cost is
  known), insurance claim drafts and the hash-chained audit are written
  atomically with the sale. Returns reverse stock and controlled-register
  entries exactly once.

The legacy warehouse ledger (`stock_movements`, migrations 0060/0064) is
kept for warehouse views and is synced by purchasing/supply-chain moves;
the authoritative pharmacy ledger is `pharmacy_stock_movements`.

## Modules

- **Stock & stocktake**: product master profile (generic, strength, form,
  pack/unit conversion, manufacturer, registration, schedule class,
  storage, substitution/therapeutic group, ingredient codes, ATC,
  min/max, preferred supplier, cost), batch holds (quarantine/recall/
  expired/damaged/supplier return/disposal with witness for controlled),
  blind stocktakes with creator≠approver, variance posting to batches,
  movements and controlled counts.
- **Medication profile & screening**: patient allergy/condition codes,
  pregnancy/renal/hepatic flags, current medication list, verified
  screening rules, pharmacist interventions, patient timeline
  (dispenses, medications, refills, interventions, services, adverse
  events).
- **Dispensing queue, refills & services**: received → preparation →
  final check (checker ≠ preparer) → ready → will-call / out for delivery
  → picked up/delivered, counselling checklist, language, teach-back,
  leaflet, pickup reference hash; refill plans with days supply,
  authorized/used refills, due dates, adherence and reminder consent;
  pharmacy services (MTM, medication review, vaccination with batch
  deduction, BP/glucose/cholesterol/weight, smoking cessation, inhaler,
  adherence, screening, home visit, telepharmacy) with consent-gated
  completion.
- **Controlled, recalls & vigilance**: controlled register
  (receipt/issue/return/transfer/adjustment/count/destruction/supplier
  return/opening balance, witness required, balance never negative),
  recall campaigns that quarantine matching batches and identify affected
  patients from dispense allocations, append-only recall actions, and
  internal adverse-event / medication-error / near-miss reports.
- **Ward & formulary**: ward stock, unit-dose, patient-specific,
  emergency, satellite and central-fill requests with FEFO issue and
  legacy ward-stock sync; formulary preferred/approved/restricted/
  non-formulary with prior-authorization flags; inter-branch transfer
  execution that actually moves batches both ways with movements.
- **Suppliers, prices & substitution**: supplier invoices with three-way
  match against purchase order and goods receipt (variance blocks
  approval/payment), price history for cost/selling/official prices,
  substitution records requiring verified equivalence plus patient (and
  where required prescriber) consent and price-difference capture.
  Goods receipt (procurement and purchasing paths) sets batch
  status/location/supplier/cost, writes movements, controlled-register
  receipts and cost price history; expired receipts are rejected unless
  explicitly quarantined.
- **Reports**: expiry buckets, low stock, stock value at cost/selling,
  controlled balances, refill due, supplier-invoice aging, open recalls,
  dispense counts.
- **DataMatrix**: GS1 scans are parsed and persisted to
  `datamatrix_scan_log`; serials are masked in responses.

## External boundaries (honest limits)

- No automatic submission to any Egyptian, Saudi or Omani authority,
  payer, insurer or traceability system exists. External gates stay
  `NOT_CONFIGURED`; recalls, adverse events, e-invoices and insurance
  claims are internal records with manual external references only.
- Clinical screening is only as complete as the locally verified rules
  the pharmacy enters. Saudi/Omani drug catalogs, prices and controlled
  schedules must come from locally verified sources.
- POS tax calculation is unchanged by country packs; tax settings and
  e-invoice drafts remain configuration/manual records.
- WhatsApp refill reminders require patient opt-in and a production
  WhatsApp number/payment/app publishing; the test connection alone does
  not send production reminders.
- Encrypted backup covers 165 tables including all pharmacy tables.
