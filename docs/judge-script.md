# LedgerMind AI in two minutes

Before presenting, sign in using a disposable copy with the two verified Orion cases described in the README. Keep INV-1082 unresolved and INV-8201 unused. Use the dedicated live test bank for cloud results. In local mode, skip the AI action and explain that Reflect is unavailable.

**0:00–0:15 · Dashboard**
“A supplier bills for 60 units. Receiving has confirmed only 45. Which record would you check first? LedgerMind helps finance teams answer that question while a reviewer stays responsible for approval.”

**0:15–0:35 · Upload Invoice PDF**
Select the sample PDF, correct the monitor description, check the amounts and confirm. Open the invoice and run investigation. “The monitor is overbilled against receipts. The keyboard is only partly billed. Both discrepancies require review.”

**0:35–1:00 · INV-1082**
Run investigation, then Investigate with AI. “Compare the two recommendations. A reviewer verified a split delivery against SHIP-2180. Hindsight retained that outcome. Recall brings CASE-1041 back, and LedgerMind checks its source. Gemini can suggest checking the outstanding shipment first. The missing units are still unconfirmed.”

**1:00–1:15 · INV-1120**
Run investigation. “Here the shipment is closed. Current evidence takes precedence, so we ask for a corrected invoice or updated receipt. Payment remains blocked.”

**1:15–1:30 · INV-1082 → Insights**
Refresh insights. “Two distinct invoices support this pattern. You can trace CASE-1041 and CASE-7101 to their orders. LedgerMind counts verified sources locally. Reflect can explain the pattern but cannot approve a payment.”

**1:30–2:00 · Human review → Evidence**
Request evidence with a reason. Submit 15 units for LAP-14 with GRN-9001 and a receipt description. Record the check, attest and verify. “The original receipt stays at 45. Effective receipts reach 60. Even an exact match awaits a separate decision.” Approve and open Audit history. “Eligibility is simulated. Execution remains NOT_EXECUTED.”

[Watch the live demo on YouTube](https://youtu.be/5fgNg3VpzQI) · [Source code](https://github.com/vigneshsiva11/ledgermind-ai)
