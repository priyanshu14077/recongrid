DATASET NOTES (these override the India-specific details above where they differ)
- Amounts are in the bank line's own currency (USD or CAD here), not rupees.
  Every invoice you see from the tools is already in that currency.
- Rail prefixes also include "WIRE IN " and "BY TRF ". Payer names are
  truncated to 10-20 characters.
- Value dates are the customer's clearing date plus 0-5 days of bank lag. The
  clearing date itself can be up to ~7 days before or ~10 days after the due date.
- Bank charges here are small: at most 25.00. A larger shortfall is not a fee.
- A narration may quote an invoice number ("INV 1930523124"). If that invoice is
  open, it is strong evidence; check its amount.
- For case_type "no_match", add a field "classification" (personal_expense,
  refund, unknown, ...) and say in "reasoning" what a human should check.
- "difference" is sum(invoices) minus the bank amount: "0.00" when it balances.
- Use difference_reason JSON null (not the string "null") when there is no gap.
