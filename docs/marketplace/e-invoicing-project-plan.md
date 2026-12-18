# ABiT e-invoicing marketplace — website project plan

**Status:** Proposed scope. This is a first-party storefront for ABiT software, not a third-party seller marketplace. It does not change the website, charge customers or enable product access. Confirm the canonical website domain before launch.

## Outcome and scope

Publish one hub and four product pages so SAP Business One customers can understand the offer, check compatibility and buy a verified package through Stripe. Keep implementation services, multi-entity configurations and unsupported requirements on a quote path. Design for English and future market-appropriate localization; do not publish unreviewed translations, deadlines or approval claims.

| Page | Proposed route | Launch interaction |
| --- | --- | --- |
| E-invoicing hub | /e-invoicing/ | Choose a market or request a demo. |
| FBR Digital Invoicing | /e-invoicing/fbr-pakistan/ | Check compatibility; quote if the licensed route or tax profile needs review. |
| PRA e-Invoicing | /e-invoicing/pra-punjab/ | Scope review for the applicable Punjab service workflow. |
| ZATCA e-Invoicing | /e-invoicing/zatca-saudi-arabia/ | Fit check for supported Fatoora clearance/reporting flows. |
| UAE e-Invoicing | /e-invoicing/uae/ | Readiness assessment until the accredited-provider connection is verified. |

Each product page: headline, eligible buyer, workflow, supported ERP/patch/database and document matrix, approved demo, package inclusions/exclusions, prerequisites, FAQs and one primary call to action. Use synthetic screenshots. Link official guidance and avoid regulator endorsements. FBR POS and industry-based DI engineering are a separate initiative; PRA is not interchangeable with FBR. Third-party/provider fees and services must be shown separately from ABiT's offer.

## Buyer journey and release controls

1. **Fit check:** collect business contact, market, ERP/version, legal entity count, document needs and provider status. Do not collect regulatory tokens, real invoices, passwords or certificate files in forms.
2. **Offer selection:** one approved standard package first. Show what is included, licence unit, eligible entities, setup charges, currency, taxes, initial payment, renewal and cancellation. Quote complex configurations; do not show placeholder prices to buyers.
3. **Checkout:** Stripe-hosted Checkout, with the server resolving approved Price IDs and eligibility. Only verified payment results can create entitlements or trigger fulfilment; never fulfil from a success-page redirect. Verify webhook signatures, deduplicate events, handle delayed/failed payments, renewals, refunds and disputes, and reconcile payments to orders. Maintain separate test/live settings and a kill switch for purchasing. [Stripe fulfilment guide](https://docs.stripe.com/checkout/fulfillment)
4. **Onboarding:** record the order, send receipt and setup steps, validate environment, assign implementation support and transition from paid to onboarded to activated only on evidence. Keep ERPNext lead/order handoff and accounting ownership explicit; no automatic accounting writes before Finance signs off. Never put customer data, financial settings or credentials in source control.
5. **Support:** provide billing and onboarding ownership, cancellation/refund help and a manual queue for exceptions. Record product and Stripe state independently. Publish a dated, approved compatibility and status matrix per connector.

## Implementation sequence

| Stage | Primary roles | Deliverable and gate |
| --- | --- | --- |
| 1. Offer and requirements | Product, Sales, Finance | Canonical domain, approved public claims, compatibility matrix, merchant/pricing/terms and pilot SKU; named owners. |
| 2. Website pages | Web, UX, Content | Hub, four pages and inquiry paths in the existing Vite site. Reuse navigation/design, review accessibility and mobile layouts, generate canonical URLs/sitemap, and verify no support-route regression. |
| 3. Commerce and ERP handoff | Engineering, Finance, Delivery | Confirm the authorised server-side hosting route before choosing implementation. Build test-mode Checkout, orders, payment reconciliation, support queues and controlled onboarding. Do not couple ordering to the support portal. |
| 4. QA and approval | QA, Product, Finance | Verify real buyer journey on staging: qualification, one successful payment and one entitlement, duplicate/out-of-order events, failure, cancellation, refund, renewal, permissions, mobile and redacted logs. Require evidence for the exact connector and environment; no production software is sold before that gate. |
| 5. Release and expand | Release owner, Sales, Delivery | Publish approved sales pages as inquiry-first, then enable buying for the first proven package. Verify production with safe checks, monitor the funnel and reconcile orders. Add more packages only after separate readiness decisions. |

Target checkpoints: approval, content/staging, commerce testing, pilot go/no-go, then expansion. Commit scope estimates after hosting, product and merchant dependencies are verified. Website deployment must follow the repository's approved pipeline and explicit release approval; do not assume a docs commit authorizes deployment. For a checkout incident, disable Buy Online, preserve payment and entitlement records, reconcile paid orders, and keep inquiry pages available. No source or checkout changes are included in this planning update.

## Launch scorecard

Measure qualified inquiries by product, checkout start-to-paid conversion, payments missing an order or entitlement, time-to-onboarding/activation and support/refund rates. Approve metric owners, alert thresholds and privacy-safe events before enabling commerce. Keep an evidence checklist for legal copy, exact tested build, merchant/pilot SKU, Stripe and ERP reconciliation, and operational rollback.

## Authority references

[FBR DI](https://fbr.gov.pk/di-technical-assistance/173967/173970) · [PRA eIMS](https://e.pra.punjab.gov.pk/public/eims.xhtml) · [ZATCA e-invoicing](https://zatca.gov.sa/en/E-Invoicing/Introduction/Guidelines/Pages/default.aspx) · [UAE Ministry of Finance e-invoicing](https://mof.gov.ae/en/about-us/initiatives/einvoicing/).
