# LedgerMind AI

LedgerMind AI helps finance reviewers investigate invoice discrepancies. It extracts data from supported text PDFs for human confirmation, then compares invoice lines with purchase orders and goods receipts using deterministic rules. In our synthetic example, a supplier bills 60 units while receiving records 45. A verified split delivery changes the first recommended check. A closed shipment on another order overrides that precedent.

Hindsight retains verified outcomes, recalls relevant cases and interprets recurring patterns through Reflect. LedgerMind checks provenance and counts independent cases locally. Gemini uses read-only tools to explain the evidence. Reviewers can reconcile receipts, inspect the audit trail and make a separate approval decision. The prototype simulates eligibility and never transfers funds.

[Watch the live demo on YouTube](https://youtu.be/5fgNg3VpzQI) · [Source code](https://github.com/vigneshsiva11/ledgermind-ai)
