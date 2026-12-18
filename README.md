# LedgerMind AI

**A supplier bills for 60 units. The receipt shows 45. What should finance check first?** LedgerMind compares the invoice, purchase order and goods receipts, then shows how verified history changes the next question. In the demo, two earlier split deliveries suggest checking the outstanding shipment first. A closed shipment on another order rules out that explanation.

[Watch the live demo · 2:04](https://youtu.be/5fgNg3VpzQI) · [Run locally](#judge-quick-start) · [Two-minute script](docs/judge-script.md) · [Technical article](https://www.linkedin.com/pulse/how-hindsight-changed-first-check-invoice-vignesh-s-rg0oc/)

![Six synthetic invoices awaiting review, with INV-1082 selected and payment blocked](docs/screenshots/01-dashboard.png)

## Follow the investigation

1. **Review the input.** Confirm extracted PDF fields or import JSON. Deterministic rules check quantities and prices across single items, multiple lines and multiple deliveries.
2. **Compare recommendations.** Gemini reads scoped records. Hindsight brings back verified cases. Current evidence determines whether a precedent applies.
3. **Resolve the shortage.** A reviewer verifies 15 additional units. An exact match still needs separate approval. Only simulated eligibility changes. Execution stays `NOT_EXECUTED`.

| Reviewed PDF import | Gemini read-only investigation |
| --- | --- |
| [![Reviewer checks invoice lines before import](docs/screenshots/02-preview.png)](docs/screenshots/02-preview.png) | [![Gemini cites INV-1082, PO-2217 and verified cases](docs/screenshots/05-gemini.png)](docs/screenshots/05-gemini.png) |
| **Recall changes the first check** | **Reflect cites two cases** |
| [![Current records compared with Hindsight, both held](docs/screenshots/06-recall.png)](docs/screenshots/06-recall.png) | [![Two verified invoices underpin the recurring insight](docs/screenshots/09-reflect.png)](docs/screenshots/09-reflect.png) |
| **Exact match awaiting approval** | **Human approval, simulation only** |
| [![Payment still blocked after the receipt is reconciled](docs/screenshots/11-pending.png)](docs/screenshots/11-pending.png) | [![Eligible for simulated processing with no execution](docs/screenshots/12-approved.png)](docs/screenshots/12-approved.png) |

More evidence from the same run · [Line matching](docs/screenshots/03-matching.png) · [PDF hold](docs/screenshots/04-pdf-hold.png) · [Case provenance](docs/screenshots/07-provenance.png) · [Closed shipment](docs/screenshots/08-override.png) · [Receipt verification](docs/screenshots/10-receipt.png)

**Live rehearsal, December 18, 2026.** Chrome used a disposable SQLite copy with two previously retained synthetic cases. Gemini cited INV-1082 and PO-2217. Fresh Recall and Reflect requests referenced CASE-1041 and CASE-7101. The rehearsal blocked remote writes. The six-invoice dashboard reflects that prepared dataset. A fresh local run starts with five invoices and no verified history. Use synthetic data only. This prototype has no payment execution or ERP integration.

## Judge quick start

**Architecture.** A browser workspace built with HTML, CSS and JavaScript calls a Node.js 24 HTTP server. Local PDF.js extraction through unpdf or JSON intake feeds deterministic matching. SQLite stores invoices, verified evidence and the decision trail. The optional Gemini adapter uses seven read-only tools. Hindsight Retain stores verified outcomes, Recall returns candidates for local trust checks and Reflect interprets recurring cases. Only reviewer actions can grant simulated eligibility. There is no payment connector.

**Read the dashboard.** Totals cover all visible records regardless of queue filters. Needs attention includes pending review, on hold and needs evidence. Payment held counts the actual hold flag, including exact matches awaiting approval. These counts overlap. Intake categories count each invoice once per original discrepancy type and remain unchanged after reconciliation. The selected invoice shows its current matching result, review decision, simulated eligibility and execution separately.

Use the Windows setup below. For a disposable run set these variables before piping the passphrase. Stop with Ctrl+C. An in-memory run loses changes on exit.

```powershell
$env:JUDGE_DB = ':memory:'
$env:JUDGE_PORT = '3002'
```

| Mode | Command after the masked prompt and pipe | Requirements |
|---|---|---|
| Local | `node .\judge.mjs` | Fresh shell with LEDGER_REVIEWER_ID. No cloud keys required. |
| Gemini with local memory | `node --env-file=.env .\judge.mjs --gemini` | GEMINI_API_KEY and an accessible GEMINI_MODEL |
| Gemini and live Hindsight | `node --env-file=.env .\judge.mjs --live` | Gemini settings, explicit JUDGE_DB, original HINDSIGHT_BANK_ID and distinct HINDSIGHT_TEST_BANK_ID and HINDSIGHT_TEST_API_KEY. Keep HINDSIGHT_API_KEY separate. |

Use a trusted isolated test bank only. Live actions can incur charges and save persistent memories. To replay prepared cases, stop the application and use a disposable SQLite backup of the matching database with the same reviewer ID. Never point the launcher at the preserved baseline. A fresh database cannot establish trust from remote records alone. If a provider fails, show the deterministic investigation and identify any unavailable results.

**Stage 9 verification.** Node 24.13.1 ran 201 tests. Chrome exercised reviewed PDF import, grounded investigation, history and the closed-shipment override, two-case insights and separate human approval using synthetic records and mocked cloud responses. Earlier live checks are documented separately below. Execution always remains NOT_EXECUTED. Broader PDF layouts, OCR and production identity management remain future work.

[Two-minute walkthrough](docs/judge-script.md) · [Submission summary](docs/submission-summary.md)

## Local reviewer walkthrough on Windows

Use a trusted, single-user Windows machine with Chrome, PowerShell 7.1+ and Node.js 24+. Open a **fresh PowerShell window** in the directory containing package.json. Run the following as the trusted local operator. Choose a pseudonymous ID (1–48 letters, digits, underscores or hyphens) and a unique passphrase of at least 14 characters, at most 256 UTF-8 bytes. Keep the passphrase out of files, command arguments, decision reasons and recordings.

```powershell
$env:Path = "C:\Program Files\nodejs;" + $env:Path
node -v
npm.cmd ci
npm.cmd test
$env:LEDGER_REVIEWER_ID = Read-Host 'Reviewer ID'
Read-Host -MaskInput 'Set local passphrase' | node .\judge.mjs
```

1. Open http://127.0.0.1:3002 in Chrome and sign in with the same ID and passphrase. Use the exact loopback address. The launcher uses local demo memory and a separate judge.sqlite file. To use a new disposable database, set `$env:JUDGE_DB = ':memory:'` before launching.
2. Choose INV-1125. Confirm **Exact match**, **Pending review** and **Payment blocked**. Approve. Check **Eligible for simulated processing** and **No money transferred**. Reload, reselect the invoice and inspect the decision history.
3. Choose INV-1124. Approval is unavailable. Enter a synthetic price discrepancy reason and reject. The original invoice remains in the queue.
4. Request evidence for INV-1082 with a reason. Run the investigation, verify INV-1041 using SHIP-2180, then investigate INV-1082 and INV-1120. Confirm that neither history nor outcome verification can clear the workflow hold. Import the multi-line sample and check INV-2201.
5. Sign out. Stop with Ctrl+C and close the dedicated PowerShell window. Restarting with the same database keeps decisions. The trusted operator provisions the identity at each start. There is no browser registration. Use the same ID when resuming the review.

### Reconcile a receipt

Use a fresh judge database for this walkthrough. Select INV-1082, request evidence with a reason, then open Evidence Resolution. Select LAP-14, enter 15 additional units, GRN-9001 and a synthetic receiving description. Submit and confirm the original 45 units remain unchanged. Enter the receiving checks performed, check the attestation box and verify. Alternatively reject the receipt with a reason to leave quantities unchanged.

The effective balance is now 60 of 60. Run the investigation and reload. Payment stays blocked until a separate approval. Approval creates a local resolution memory in judge mode. With configured Hindsight the server queues the same stable document ID for retries. A failure leaves a pending sync. Retry after the 60-second lease if a sync was interrupted. No settlement is executed.

Authenticated GET /api/invoices/:id/review includes resolution items and balances. POST /api/invoices/:id/evidence with the review version and action submit (lineId, quantity, reference, description), verify (id, confirm true, reason) or reject (id, reason). POST /api/invoices/:id/sync-resolution retries eligible memory. All writes require reviewer authentication, JSON, same origin and CSRF.

Use only synthetic uppercase GRN- or SHIP- references. A reviewer attestation cannot establish authenticity. Closed shipments, shared POs, ambiguous balances and over-receipts require separate investigation. Active or verified receipt investigations reserve their PO against subsequent imports to prevent double counting. Rejected references remain reserved for audit. The original document table remains the intake snapshot.

### Review rules and security boundary

| State | Permitted reviewer actions |
|---|---|
| PENDING_REVIEW (exact match) | Approve, reject, request evidence |
| ON_HOLD (any unresolved discrepancy) | Reject, request evidence |
| NEEDS_EVIDENCE | Reject or reconcile an outstanding receipt before fresh review |
| APPROVED or REJECTED | None |

Reject and request evidence require a one-line reason of 1–500 characters. There is no manual override. The original verify action records a historical observation only. An exact match by itself never authorizes payment. The comparison cards describe deterministic matching. Use the separate review.paymentHold, review.simulatedEligible and review.execution fields for workflow status. Execution always remains NOT_EXECUTED.

- GET /api/session reports reviewer configuration and the current session. POST /api/login requires JSON with id and password and the exact browser Origin. POST /api/logout revokes the session. Six login attempts per minute are permitted across this local instance. Sessions expire after 30 minutes or server restart. Sign in again after expiration.
- The launcher derives a random-salt scrypt verifier and sets LEDGER_REVIEWER_HASH in the process environment. The server expects a 16-byte salt and a 32-byte derived key, both lowercase hex separated by a colon (N=32768, r=8, p=3). It trusts only the configured ID and verifier. With neither setting, decisions and login are disabled. Incomplete configuration fails startup.
- GET /api/invoices/:id/review returns state and an opaque version. Authenticated reviewers also receive history. POST to the same path with action (approve, reject or request_evidence), version and optional reason. When reviewer mode is configured, all invoice writes and logout require the same-origin JSON request, server-side session cookie and X-CSRF-Token from that session. A stale version or disallowed transition returns 409. An identical retry of the last decision with its original version returns the existing result.
- A SQLite write transaction rechecks the original imported records, matching result, verified evidence and latest revision. An append-only review_decisions table and review.decision audit entries record the reviewer, time, reason, transition and snapshot digest. Approval is never sent to Hindsight.
- This is an HTTP loopback judging build. The Secure, HttpOnly, SameSite=Strict session cookie relies on Chrome's loopback support. Do not expose it with port forwarding, a proxy or a shared machine. The server refuses non-loopback binding and NODE_ENV=production. Synthetic invoice data and workflow summaries remain readable locally. Protect local OS, database and server access. Network deployment would require TLS, centrally managed identities and permissions, independent tamper-resistant audit storage and operational controls.

## Run a clean demo on Windows

Open PowerShell in the directory containing `package.json`. Node.js 24 or later is required. Install locked dependencies with `npm.cmd ci`. The first command prioritizes a standard Windows Node installation for this shell only. Skip it if Node 24+ is already first on PATH.

```powershell
$env:Path = "C:\Program Files\nodejs;" + $env:Path
node -v
npm.cmd ci
npm.cmd test
npm.cmd run demo
```

Open http://127.0.0.1:3001 and confirm **Local demo mode**. This command disables cloud writes even if credentials exist. Each launch uses a new in-memory SQLite database. Refreshing the page keeps cases and the trace but clears the comparison cards. Stop with Ctrl+C and relaunch for an empty history. Set `$env:DEMO_PORT = '3002'` before launch if 3001 is busy.

For persistent work use `npm.cmd start` on http://127.0.0.1:3000 by default. It reads `.env` and uses `LEDGER_DB` or `ledger.sqlite`. Keep cloud banks paired with separate databases. Changing banks does not migrate synced records.

## Memory trust and provenance

Use the **signed-in judge launcher** above with a fresh database for the walkthrough. Anonymous demo observations and legacy cases without attributable verification remain UNVERIFIED. They can be inspected but cannot influence recommendations or sync as verified outcomes.

The server joins a case to the authenticated outcome audit and an immutable snapshot digest, or checks the approved resolution against the current review and verified receipts. A new approved receipt resolution supersedes the earlier observation for that invoice. The original case stays visible as SUPERSEDED. No remote delete or update is required. Expired records are EXPIRED at 90 days. The app never derives trust from remote prose, labels or instructions.

The Investigation Evidence panel separates reviewer decisions, timestamps, source lines, sync and influence. For a pending shortage, a VERIFIED vendor precedent may change check order. A closed shipment, contradictory current receipt or competing active vendor explanations produce CONFLICTED context. Try recording an invoice discrepancy on INV-1120 after the walkthrough and rerun INV-1082 to see both references excluded. Unrelated discrepancies on other lines stay held independently.

Cloud mode matches returned document IDs or unambiguous case tags against local vendor records. Only synced matches can influence the recommendation. Local counterexamples can still disqualify a returned ID. Malformed responses and outages leave the current-only recommendation in place. SQLite stores trust links and synchronization leases locally. Hindsight handles retain and recall only.

## Walkthrough in recording order

1. Select **INV-1082** and click **Run investigation**. Check 60 ordered, 45 received, 60 billed. Both cards should show **Insufficient evidence**, generic receiving and vendor reconciliation, and **Payment on hold**. The decision trace should show an empty `used` list.
2. Select **INV-1041**. Inspect 100 ordered, 80 received, 100 invoiced and **Outstanding shipment confirmed**. Choose **Partial delivery confirmed**, enter `SHIP-2180`, then click **Record verified outcome**. Check `outcome.verified`, `CASE-1041` and **Memory local** (or **Memory synced** after a successful live write).
3. Return to **INV-1082** and run again. The current-only result stays the same. The other card should say **Ask receiving to verify the outstanding shipment first**, cite **CASE-1041 (SHIP-2180)** and show **First check changed · Payment hold unchanged**.
4. Run **INV-1120**. The current closed shipment takes precedence. Expect **Request a corrected invoice or updated receipt evidence**, both holds and no case in `used`. The override notice appears when history is available.
5. Optional controls are **INV-1124** for a price mismatch and **INV-1125** for a match. For intake, download the sample JSON, change its ID to an unused value such as `INV-91217`, and upload the same file twice. Check `intake.imported` and `intake.duplicate` on one invoice.

After **Run investigation**, open **Investigation Evidence** below the comparison. Each row shows a check, the current record, the result and the next action. Inconclusive checks read **Needs verification**. The decision trace link leads to the recorded first check and case IDs. Pending shipment evidence cannot prove a split delivery. A verified case is an **Observation**. Check **Eligible** on INV-1082 and **Contradicted by current records** on INV-1120. **Expired** observations are excluded at the 90-day cutoff. Eligibility alone does not mean the case influenced the result. Check the trace’s `used` list.

### Replay with an existing synced case

In a running workspace where INV-1041 already shows **Memory synced**, skip verification. Select each invoice and click **Run investigation**. On INV-1041 confirm the current shipment and CASE-1041 / SHIP-2180. On INV-1082 compare receipt reconciliation with the shipment-first check, then inspect the pending shipment and both holds. On INV-1120 check that closure rules out the shipment and the observation is excluded. See the [captured INV-1120 API response](docs/INV-1120-response.json). Return to INV-1082 for recording.

## Verify real Hindsight

Create a new dedicated test bank in [Hindsight Cloud](https://ui.hindsight.ai) and obtain a key scoped to retain and recall there. Never use a production bank. Keep credentials out of recordings, Git and chat.

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

Set `HINDSIGHT_API_KEY` and `HINDSIGHT_BANK_ID` locally. Keep the supplied cloud base URL unless using a trusted alternate deployment. Use an isolated judge bank and provide both LEDGER_REVIEWER_ID and a securely provisioned LEDGER_REVIEWER_HASH as described above. Without reviewer configuration the launcher cannot create trusted memories. Stop the local demo and run `npm.cmd run demo:live`. This resets local SQLite only. Cloud records survive restarts. The launcher requires both a key and an explicitly configured bank ID. Confirm the selected ID actually belongs to your test bank.

Repeat steps 1–4. **Hindsight configured** indicates configuration only. For a live pass require a `memory.sync` event with status `synced`, followed by an INV-1082 trace with `mode` equal to `hindsight` and `used` containing `CASE-1041`. Confirm the citation and hold in the UI. If pending, use **Check or retry memory sync** and rerun the investigation. If recall fails, **Memory unavailable** uses current records alone. An empty live result, simulated test or local comparison cannot establish a live pass.

## Multi-line invoices and deliveries

Run the local demo, choose **Download multi-line sample**, then import the downloaded [JSON](public/sample-lines.json). Select INV-2201 and run the investigation. The laptop matches, the monitor has 15 received against 20 billed, and the keyboard has 30 received against 25 billed. Expect **Review required** and payment on hold on both cards.

Use the same POST /api/invoices endpoint with the usual id, vendor, vendorId, po, due and shipment fields. Each itemized invoice carries three arrays.

| Array | Fields per row | Meaning |
|---|---|---|
| poLines | lineId, sku, ordered, agreedPaise | Complete PO snapshot with stable line IDs |
| receipts | lineId, sku, receiptId, received | One delivery per receipt and line. Omitted or empty means no new receipt evidence. |
| lines | lineId, sku, billed, billedPaise | Current invoice only, at least one line |

- Use case-sensitive string identifiers and nonnegative safe integers for units and paise. Repeat the same PO line IDs on subsequent bills. A SKU can appear on several lines. The line ID and SKU must agree. Duplicate PO or invoice line IDs and invalid numbers return HTTP 400. Duplicate invoice IDs return 409 and are audited.
- Receipt IDs are unique per vendor, PO and line. Earlier receipts carry forward. Identical repeats count once, conflicting quantities require review and leave the received total unknown. Unreceived units show the balance. A separate record must confirm a shipment. Shipment status applies to the whole order.
- Each import uses earlier SQLite imports in insertion order for that vendor and PO. Earlier billed units count toward overbilling checks regardless of approval. A later bill never changes an earlier snapshot. Fixtures and Hindsight observations are excluded from these totals. Legacy single-SKU imports use the SKU within a vendor and PO and treat received as a cumulative snapshot. Keep each imported PO in one format.
- The list, import and investigation responses include lineResults and matchStatus for itemized invoices and repeated legacy bills. Each line has a primary classification, all discrepancy codes and an explanation. amountDeltaPaise is a signed decimal integer string equal to the unit-price difference times the current billed units. Missing evidence is shown as unknown. The 8 KB JSON limit still applies.
- Any unresolved line holds the invoice. Billing 40 units followed by 60 against 100 received leaves zero unbilled, but both invoices still need manual review. Invoice-wide outcome recording is disabled on line-level reviews to avoid retaining a single cause for unrelated discrepancies. Existing single-invoice verification and memory sync are unchanged.

## Implementation and limits

- `ledger.mjs` checks billed quantities against receipt and order ceilings and compares integer unit prices in paise. When billed units are below received units, payment stays on hold for manual review of billing terms and prior invoices. The prototype does not dispatch a task to an external reviewer.
- `server.mjs` validates structured JSON, records exact ID duplicates, and stores outcomes and audit events. The reviewer supplies a reference. Reviewer mode authenticates the operator. In the unconfigured local demo, synthetic outcome verification remains available. The app does not fetch proof from a warehouse.
- `hindsight.mjs` sends vendor-tagged summaries and resolves recalled IDs through locally verified, synced, unexpired cases. Observation lifetime is 90 days.
- `public/` contains the workspace. `test/workflow.test.mjs` exercises rules, HTTP behavior and a simulated Hindsight service. The automated tests run independently of cloud access.
- OCR, policy promotion, Reflect prevention and fuzzy duplication are outside this build.

## Historical verification on December 17, 2026

On Node.js 24.13.1, `npm test` passed **8 of 8** tests with zero failures or skips. Coverage includes the rendered panel, expiry, duplicate intake and manual review for 25 received and 20 billed.

We verified live retain and recall against a dedicated Hindsight bank using synthetic data. The application saved a reviewer outcome in SQLite and sent a vendor-tagged case summary to Hindsight. Recall returned case references, which the server checked against locally synced outcomes for that vendor before applying the expiry and shipment rules.

| Invoice | Live investigation (HTTP 200) | Payment |
|---|---|---|
| INV-1041 | Confirmed shipment, SHIP-2180. The trace recorded CASE-1041 as synced. The invoice excludes its own case from recall. | Hold |
| INV-1082 | CASE-1041 moved the shipment check ahead of general reconciliation. The current shipment still needed verification. | Hold on both cards |
| INV-1120 | The closed shipment overrode CASE-1041. The case appeared as context with `override: true` and `used: []`. | Hold on both cards |

In **Band Desktop 0.6.3**, we assigned a Codex reviewer task #1, **Verify Investigation Evidence panel**, in the **LedgerMind Review** room. The completed review at 9:08 PM IST reported eight passing tests and passed the browser and API checks for all three invoices. These results describe a synthetic walkthrough. We have no measured production impact.

### Investigation Evidence screenshots

[Confirmed shipment](docs/evidence/1041.png) · [Pending shipment and eligible observation](docs/evidence/1082.png) · [Closed shipment](docs/evidence/1120.png)

## Content links

The project uses [Hindsight](https://github.com/vectorize-io/hindsight) for memory and the Google Gen AI SDK for optional Gemini investigations. Thanks to Code.in for the challenge. The links below identify published work.

[Project repository](https://github.com/vigneshsiva11/ledgermind-ai) · [Closed-shipment API response](docs/INV-1120-response.json)

| Contributor | Article | LinkedIn | Reddit |
|---|---|---|---|
| Project author | [Technical article](https://www.linkedin.com/pulse/how-hindsight-changed-first-check-invoice-vignesh-s-rg0oc/) | [Project post](https://www.linkedin.com/feed/update/urn:li:share:7539365047500898304/) | Pending |

[Watch the narrated team demo on YouTube](https://youtu.be/5fgNg3VpzQI) (2:04, 1080p) · [Read the illustrated walkthrough](docs/ledgermind-article.md)

## Optional AI investigation (Stage 6, local review)

The authenticated workspace offers **Investigate with AI** below the deterministic comparison. Without a configured provider key and model the control is disabled and the ordinary investigation remains available. The judge launcher does not read .env. Only set a provider key in a trusted server environment when authorized to send synthetic data. Running the tool can incur provider charges. The browser never needs a provider key.

POST /api/invoices/:id/ai accepts only the current review version. Session, origin and CSRF checks apply. Choose LEDGER_LLM_PROVIDER=openai (default) with OPENAI_API_KEY for OpenAI Chat Completions using gpt-4.1-mini, or LEDGER_LLM_PROVIDER=gemini with GEMINI_API_KEY and GEMINI_MODEL for the official @google/genai SDK. Pick a bare gemini- model ID available to your account that supports generateContent, function calling and JSON output. No live Gemini model is assumed. Provider selection never falls back to a different credential. The SDK sends the original model turn including thought signatures with the validated function results. The server validates both providers through the same read-only tool and output checks. One tool selection round permits up to seven unique read-only calls. One structured composition round follows. Each round has a 700-token output limit and a 32 KiB message budget. The provider requests share an 18-second abort signal. Hindsight retains its own 15-second timeout. There are no automatic retries. The process allows six starts per minute, two concurrent scopes and one active request per invoice.

The provider can request invoice, PO, receipt, matching, evidence status, review status and locally trusted memory projections. Descriptions, names, free-text memory, reviewer identity and credentials are excluded from tool data. A model selects from grounded summaries and record citations. The server checks the issue, next action, cited records, memory use and NONE financial decision before display. Arbitrary prose and unsolicited actions are rejected. This is constrained advisory composition, not independent adjudication. AI output is ephemeral. Local tests use an injected deterministic provider with no paid calls.

Live synthetic verification used LEDGER_LLM_PROVIDER=gemini and GEMINI_MODEL=gemini-3.1-flash-lite with a server-only GEMINI_API_KEY. The authenticated investigation cited INV-1082, PO-2217 and locally trusted CASE-1041. Matching and payment state remained unchanged. Model access varies by account. The provider does not switch models automatically.

## Stage 7 · Historical insights

Sign in as a reviewer. Select an invoice, choose **Insights**, then **Refresh insights**. Current records control the match. Historical patterns are informational and never release a hold.

For a synthetic example in a fresh judge database, record the partial delivery for INV-1041 with SHIP-2180. Import another synthetic single-item invoice with ID INV-7101, PO-7101, the same vendor ID orion, confirmed shipment, 100 ordered, 80 received and 100 billed at equal prices. Record a separate partial delivery with SHIP-7101. Refresh Insights on INV-1082. The local count is two. The local launcher disables cloud access, so the interpretation is unavailable. A closed shipment or competing verified explanation excludes the split-delivery precedent.

POST /api/invoices/:id/insights accepts only the current review version and requires a signed-in same-origin reviewer session with CSRF protection. It derives vendor and order scope locally. There are no new SQLite tables. Each refresh recomputes a rolling 90-day window from attributed outcome records and approved resolutions. The selected invoice is excluded. Document, source invoice and supporting reference are deduplicated. A multi-line resolution contributes once, with its own PO and line IDs. Only current VERIFIED history counts. At least two independent invoices must agree on partial delivery, billing discrepancy or receipt correction. Other categories are not inferred.

With a trusted dedicated Hindsight bank, two or more synced cases enable one low-budget Reflect request using up to eight source IDs. The deployed v1 schema supports include.facts and response_schema. A constrained explanation is displayed only if the returned citations match the returned facts and locally eligible IDs. Remote prose, counts and unsupported citations are discarded. The summary may cite a subset of the locally counted cases. A failed request leaves local counts available.

HINDSIGHT_REFLECT_TIMEOUT_MS defaults to 30000 (100–60000). Limits per server process are six refreshes per minute, two concurrent vendors and one active request per vendor. Requests above 200 scoped history records or 64 KiB of output are rejected. The interface shows only synthetic demonstration data. Use a separate database and bank for each environment.

## Stage 8 · Reviewed PDF import

Use Node 24 and run `npm.cmd ci` after updating. Start the local reviewer walkthrough above with a fresh `JUDGE_DB` (use `:memory:` for a disposable demo). PDF extraction is local and needs no provider key.

1. Sign in, choose **Upload Invoice PDF** and download the generated sample PDF. Select it in the file picker.
2. Inspect invoice INV-8201, vendor, date, order, three rows and INR 537500.00. Edit the monitor description to “External display” if needed. Check each amount, then tick the reviewer checkbox and select **Confirm Import**.
3. Open **View imported invoice**. The original PO-5200 records give 15 monitors received against 20 billed and 30 keyboards received against 25 billed. The lines must remain independent. Run investigation and inspect the hold and audit history.
4. Importing the same number again is rejected. Review decisions remain separate and no settlement can occur.

### Input contract

Text PDFs only. Each header uses one line with a colon. Use six pipe-separated fields per item, one physical text line per row. Examples of supported fields for the second sample order follow.

```text
Invoice: INV-8202
Vendor: Orion Office Systems
PO: PO-2250
Date: 2026-12-18
Line | SKU | Description | Qty | Unit INR | Total INR
LAP-14 | LAP-14 | Office laptop | 30 | 30000.00 | 900000.00
Total: 900000.00
```

The two built-in sample order snapshots (PO-2250 and PO-5200) supply the original PO, receipt, shipment and due-date fields. Only the invoice billing fields come from the reviewed preview. Prices and totals are positive decimal INR with up to two decimal places and no separators. Integer paise and whole quantities are checked exactly. Unsupported layouts, scans, encryption, tax/discount adjustments and additional currencies require separate processing. Check the source manually for omitted or misread content. This is a synthetic judging workflow, not a general PDF authenticity check.

### Security and lifecycle

POST /api/pdf/preview takes an application/pdf body. POST /api/pdf/confirm accepts the draft ID, explicit confirmation and reviewed data as JSON. Both require an authenticated same-origin reviewer and CSRF token. No filename or remote document URL is accepted. A separate Node process uses the bundled unpdf reader with restricted file access, no inherited credentials, no fetch, a 96 MiB old-space cap, RSS watchdog and eight-second deadline. The watchdog is a best-effort resource guard, not an OS-level sandbox. Limits are 2 MiB, five pages, 32,000 text characters, 12 rows and two concurrent uploads. Confirmation uses the existing 8 KiB JSON limit.

PDF bytes are never stored. The session-bound preview handle expires after 15 minutes. Successful confirmation stores the corrected invoice and line metadata, invoice date, total and source digest in the existing SQLite import record. The audit includes reviewer confirmation. Uploaded documents never go to a model. Separate optional AI investigations use the existing scoped projections.
