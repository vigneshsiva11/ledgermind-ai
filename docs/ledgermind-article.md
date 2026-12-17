# How Hindsight Changed the First Check on an Invoice

The purchase order said 60 laptops. The receiving record showed 45. The supplier billed for 60. I could write a rule that spotted the difference in one line, but that rule couldn’t tell me who to call first. The warehouse might be waiting for a second shipment. It might have received the goods and forgotten to post a receipt. The supplier might have billed early. The useful question was which possibility I could check first.

We built LedgerMind AI to explore that question. It compares a supplier invoice with the purchase order and goods receipt, investigates discrepancies, and uses verified vendor history to prioritize a follow-up. The walkthrough uses synthetic records so the same decisions can be inspected without exposing real supplier or payment data.

## Three records, one discrepancy

Accounts payable teams use three-way matching to compare what an organization ordered, what it received, and what the supplier billed. LedgerMind runs quantity and price checks in backend code. The invoice for 60 units remains on hold because the system only has a receipt for 45. That decision has the same basis throughout the walkthrough.

The quantity check in ledger.mjs records both values.

```js
if (invoice.billed > invoice.received) {
  flags.push({
    code: 'QUANTITY_MISMATCH',
    expected: invoice.received,
    actual: invoice.billed
  });
}
```

A flag establishes the shortfall. The investigation adds context from the shipment record and tells the reviewer which possibilities current records support. LedgerMind presents current evidence and historical evidence in separate sections so a reviewer can follow how each contributed.

## Store the verified case

We started with another invoice from the same supplier, INV-1041. The company ordered 100 units, received 80, and was billed for 100. This time, the shipment record confirmed an outstanding delivery. A reviewer recorded partial delivery as the verified outcome and linked the synthetic evidence reference SHIP-2180. The application saved CASE-1041 locally and retained a short, vendor-scoped summary in Hindsight.

![INV-1041 shows the confirmed shipment and the reviewer’s SHIP-2180 reference.](evidence/1041.png)

The retain call sends a stable case identifier and tags the case by vendor. This abbreviated example shows one item in the payload.

```js
{
  document_id: caseId,
  timestamp: verifiedAt,
  tags: ['vendor:' + vendorId, 'case:' + caseId],
  content: verifiedCaseSummary
}
```

Each observation expires after 90 days. A single verified delivery stays an observation. The system never promotes it to a supplier policy.

The application keeps the audit record and verification state in SQLite. During recall, it matches returned case references against cases registered locally. A retrieved reference needs to point to an eligible verified case before it can inform an investigation. We separated these steps so the reviewer could trace a recommendation back to a concrete case and supporting record.

The [Hindsight agent memory documentation](https://hindsight.vectorize.io/) explains retain and recall. The [Hindsight GitHub repository](https://github.com/vectorize-io/hindsight) provides the open-source implementation, and [Vectorize’s guide to agent memory](https://vectorize.io/what-is-agent-memory) covers the broader pattern.

## Compare the same invoice twice

We went back to INV-1082, the invoice for 60 units with a receipt for 45. Without the historical case, the recommendation was to review the receiving records and reconcile the invoice with the vendor. The records established a shortage and left the cause open.

With live Hindsight recall, the result cited CASE-1041 and recommended asking receiving to verify the outstanding shipment first. The earlier case made the split-delivery hypothesis worth checking. It left the current shipment’s status unconfirmed. Both recommendations kept the invoice on hold.

The two paths use the same current invoice. The server checks whether a recalled case is still eligible before it compares the results. Here’s the relevant excerpt from server.mjs.

```js
const baseline = investigate(invoice);
const memory = await readMemory(invoice);
const {observations, eligible, override} = assessMemory(invoice, memory.records);
const enhanced = investigate(invoice, eligible);
```

![INV-1082 separates the pending shipment from the eligible historical observation.](evidence/1082.png)

The first row tells receiving exactly what to look up on PO-2217. If no shipment is on its way, the next row points to GRN-2217 and asks whether someone still needs to post a receipt for 15 units. The last row compares the invoice with the order. Both say 60, so this comparison alone cannot establish whether the supplier billed early. All three checks still say “Needs verification.”

Showing both results side by side helped me answer a more precise question than whether the agent had used memory. I could see the exact action it changed and the case that supported the change. That gives a reviewer something they can challenge if the evidence is weak.

## Let the current shipment settle the question

INV-1120 gave the system another short delivery for the same supplier. This time, the current shipment was closed. That record took precedence over the historical split-delivery precedent. The investigation called for a corrected invoice or updated receipt evidence and kept the payment hold.

![INV-1120 shows the closed shipment and the contradicted observation.](evidence/1120.png)

The gap was again 15 units, this time with 40 billed and 25 received. In the API response, override was true and the list of cases used was empty. A reviewer could still see CASE-1041 in the observations. That distinction matters when debugging recall. An empty list of used cases can mean that retrieval worked and the current order ruled out the suggested explanation. History can suggest a line of inquiry, and current documents determine whether that inquiry still applies. Showing the override gives a reviewer a way to distinguish a recent fact from a plausible pattern.

## What the review established

We ran live retain and recall in a dedicated Hindsight bank. The three invoice investigations returned HTTP 200 in Hindsight mode. We also used Band Desktop to assign a Codex reviewer to check the Investigation Evidence panel. The completed review reported eight passing automated tests and checked the three scenarios through the browser and API.

The [project source and walkthrough](https://github.com/vigneshsiva11/ledgermind-ai) include a local demo. The local command uses an in-memory SQLite database. To reproduce the live comparison, use a dedicated test bank and check both the sync event and the case ID in the subsequent investigation trace. The configured badge alone tells you only that the app found credentials.

These are synthetic cases that exercise specific behaviors. To assess how useful the workflow is for a finance team, I’d test it on held-out exceptions and ask reviewers whether it consistently suggests the right first check. I’d also include new suppliers with sparse history and cases where receiving records arrive late. Those are useful tests because the system needs to express uncertainty clearly when evidence is incomplete.

The most practical result from the walkthrough was the change in the next action on INV-1082. I could point to the verified case that helped, explain which current fact was still missing, and show the invoice remaining on hold. That is the behavior I wanted to make visible.

Shared with the [Code.in](https://www.linkedin.com/company/code-in/) community.
