# LedgerMind AI

LedgerMind compares one purchase order, one goods receipt and one supplier invoice for a single SKU. A verified vendor observation can change the first investigation step. Only current records determine the payment hold. This prototype has no payment execution, login or ERP integration. Use synthetic data only.

## Run a clean demo on Windows

Open PowerShell in the directory containing `package.json`. Node.js 24 or later is required. There are no npm dependencies. The first command prioritizes a standard Windows Node installation for this shell only. Skip it if Node 24+ is already first on PATH.

```powershell
$env:Path = "C:\Program Files\nodejs;" + $env:Path
node -v
npm.cmd test
npm.cmd run demo
```

Open http://127.0.0.1:3001 and confirm **Local demo mode**. This command disables cloud writes even if credentials exist. Each launch uses a new in-memory SQLite database. Refreshing the page keeps cases and the trace but clears the comparison cards. Stop with Ctrl+C and relaunch for an empty history. Set `$env:DEMO_PORT = '3002'` before launch if 3001 is busy.

For persistent work use `npm.cmd start` on http://127.0.0.1:3000 by default. It reads `.env` and uses `LEDGER_DB` or `ledger.sqlite`. Keep cloud banks paired with separate databases. Changing banks does not migrate synced records.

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

Set `HINDSIGHT_API_KEY` and `HINDSIGHT_BANK_ID` locally. Keep the supplied cloud base URL unless using a trusted alternate deployment. Stop the local demo and run `npm.cmd run demo:live`. This resets local SQLite only. Cloud records survive restarts. The launcher requires both a key and an explicitly configured bank ID. Confirm the selected ID actually belongs to your test bank.

Repeat steps 1–4. **Hindsight configured** indicates configuration only. For a live pass require a `memory.sync` event with status `synced`, followed by an INV-1082 trace with `mode` equal to `hindsight` and `used` containing `CASE-1041`. Confirm the citation and hold in the UI. If pending, use **Check or retry memory sync** and rerun the investigation. If recall fails, **Memory unavailable** uses current records alone. An empty live result, simulated test or local comparison cannot establish a live pass.

## Implementation and limits

- `ledger.mjs` checks billed quantities against receipt and order ceilings and compares integer unit prices in paise. When billed units are below received units, payment stays on hold for manual review of billing terms and prior invoices. The prototype does not dispatch a task to an external reviewer.
- `server.mjs` validates structured JSON, records exact ID duplicates, and stores outcomes and audit events. The reviewer supplies a reference. The app does not authenticate the reviewer or fetch proof from a warehouse.
- `hindsight.mjs` sends vendor-tagged summaries and resolves recalled IDs through locally verified, synced, unexpired cases. Observation lifetime is 90 days.
- `public/` contains the workspace. `test/workflow.test.mjs` exercises rules, HTTP behavior and a simulated Hindsight service. The automated tests run independently of cloud access.
- PDF/OCR, LLM tool calling, policy promotion, Reflect prevention and fuzzy duplication are outside this build.

## Verification on December 17, 2026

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

[Project repository](https://github.com/vigneshsiva11/ledgermind-ai) · [Closed-shipment API response](docs/INV-1120-response.json)

| Contributor | Article | LinkedIn | Reddit |
|---|---|---|---|
| Project author | [Technical article](https://www.linkedin.com/pulse/how-hindsight-changed-first-check-invoice-vignesh-s-rg0oc/) | [Project post](https://www.linkedin.com/feed/update/urn:li:share:7539365047500898304/) | Pending |

[Watch the narrated team demo on YouTube](https://youtu.be/IBPNmfyI6hU) (3:13, 1080p) · [Read the illustrated walkthrough](docs/ledgermind-article.md)
