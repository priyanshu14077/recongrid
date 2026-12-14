"""Generate a messy bank statement (plus ground truth) from a ledger of invoices.

Input : a Kaggle invoice CSV (e.g. the payment-date dataset), columns chosen via CLI.
Output: <out-dir>/ledger.csv        invoices the company expects to be paid
        <out-dir>/bank.csv          what "arrived" at the bank, with realistic mess
        <out-dir>/ground_truth.csv  the true links, read ONLY by the scorer crate

Every amount is handled with decimal.Decimal at 2 places; floats never touch money.
Runs are deterministic for a given --seed. Existing outputs are never overwritten
unless --force is passed.

Example:
  python -I tools/gen_bank.py --input data/raw/dataset.csv --amount-col total_open_amount
"""

from __future__ import annotations

import argparse
import csv
import random
import re
import sys
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from pathlib import Path

import pandas as pd

CENT = Decimal("0.01")

# Share of sampled invoices per scenario. "unpaid" invoices get no bank line.
SCENARIO_WEIGHTS = {
    "exact": 40,
    "messy_name": 15,
    "bank_fee": 12,
    "partial_payment": 8,
    "multi_invoice": 10,
    "unpaid": 15,
}
UNRELATED_SHARE = 0.08  # extra noise lines, as a share of bank lines
RAILS = ["NEFT/", "RTGS/", "IMPS/", "UPI/", "ACH CR ", "WIRE IN ", "BY TRF "]
ABBREVIATIONS = {
    "PRIVATE": "PVT",
    "LIMITED": "LTD",
    "CORPORATION": "CORP",
    "COMPANY": "CO",
    "INCORPORATED": "INC",
    "INTERNATIONAL": "INTL",
    "AND": "&",
}
UNRELATED_NARRATIONS = [
    "INTEREST CREDIT Q{q}",
    "CASH DEPOSIT BR {n}",
    "REVERSAL CHG {n}",
    "REFUND VENDOR {n}",
    "TAX REFUND {n}",
    "INTERNAL TRF FROM SAVINGS",
    "CHQ DEP {n}",
]


@dataclass
class Invoice:
    doc_id: str
    customer_id: str
    customer_name: str
    amount: Decimal
    currency: str
    posting_date: date
    due_date: date
    clear_date: date | None = None  # when the customer actually paid; None = still open


@dataclass
class BankLine:
    value_date: date
    narration: str
    amount: Decimal
    currency: str
    doc_ids: list[str] = field(default_factory=list)
    case_type: str = "unrelated"
    difference: Decimal = Decimal("0.00")
    difference_reason: str = ""


# ---------------------------------------------------------------- input parsing


def to_money(raw: str) -> Decimal | None:
    try:
        value = Decimal(str(raw).strip()).quantize(CENT, rounding=ROUND_HALF_UP)
    except (InvalidOperation, ValueError):
        return None
    return value if value > 0 else None


def to_date(raw: str) -> date | None:
    s = str(raw).strip()
    if not s or s.lower() == "nan":
        return None
    if re.fullmatch(r"\d{8}(\.0+)?", s):  # 20200126 or 20200126.0
        s = s.split(".")[0]
        try:
            return date(int(s[:4]), int(s[4:6]), int(s[6:8]))
        except ValueError:
            return None
    parsed = pd.to_datetime(s, errors="coerce")
    return None if pd.isna(parsed) else parsed.date()


def to_id(raw: str) -> str:
    """Normalise ids that pandas/Excel turned into floats: '1930438491.0' -> '1930438491'."""
    s = str(raw).strip()
    return s[:-2] if re.fullmatch(r"\d+\.0", s) else s


def load_invoices(args: argparse.Namespace) -> list[Invoice]:
    df = pd.read_csv(args.input, dtype=str, keep_default_na=False)
    cols = {
        "doc_id": args.doc_col,
        "customer_id": args.customer_id_col,
        "customer_name": args.customer_name_col,
        "amount": args.amount_col,
        "posting_date": args.posting_date_col,
        "due_date": args.due_date_col,
    }
    if args.currency_col:
        cols["currency"] = args.currency_col
    if args.clear_date_col:
        cols["clear_date"] = args.clear_date_col
    missing = [c for c in cols.values() if c not in df.columns]
    if missing:
        sys.exit(
            f"error: column(s) {missing} not in {args.input}.\n"
            f"available columns: {list(df.columns)}"
        )

    invoices: dict[str, Invoice] = {}
    skipped = 0
    for row in df.to_dict("records"):
        doc_id = to_id(row[cols["doc_id"]])
        amount = to_money(row[cols["amount"]])
        posting = to_date(row[cols["posting_date"]])
        due = to_date(row[cols["due_date"]])
        currency = (row[cols["currency"]] if "currency" in cols else args.default_currency).strip().upper()
        name = str(row[cols["customer_name"]]).strip()
        cust = to_id(row[cols["customer_id"]])
        if not (doc_id and amount and posting and due and name and cust) or not re.fullmatch(r"[A-Z]{3}", currency):
            skipped += 1
            continue
        if doc_id in invoices:  # keep the first occurrence of a duplicated doc id
            skipped += 1
            continue
        clear = to_date(row[cols["clear_date"]]) if "clear_date" in cols else None
        invoices[doc_id] = Invoice(doc_id, cust, name, amount, currency, posting, max(due, posting), clear)
    print(f"read {len(df)} rows, {len(invoices)} usable invoices, {skipped} skipped", file=sys.stderr)
    return sorted(invoices.values(), key=lambda i: i.doc_id)


# ---------------------------------------------------------------- mess makers


def short_name(name: str, rng: random.Random) -> str:
    """'Acme Private Limited' -> 'ACME PVT LT' (upper, abbreviate, strip, truncate)."""
    words = re.sub(r"[^A-Z0-9& ]+", " ", name.upper()).split()
    words = [ABBREVIATIONS.get(w, w) for w in words]
    s = " ".join(words)
    limit = rng.randint(10, 18)
    return s[:limit].rstrip() if len(s) > limit else s


def typo(s: str, rng: random.Random) -> str:
    """Drop, swap or double one letter."""
    letters = [i for i, c in enumerate(s) if c.isalpha()]
    if len(letters) < 4:
        return s
    i = rng.choice(letters[1:-1])
    op = rng.choice(["drop", "swap", "double"])
    if op == "drop":
        return s[:i] + s[i + 1 :]
    if op == "swap" and i + 1 < len(s):
        return s[:i] + s[i + 1] + s[i] + s[i + 2 :]
    return s[:i] + s[i] + s[i:]


def narration(inv: Invoice, rng: random.Random, messy: bool) -> str:
    name = short_name(inv.customer_name, rng)
    if messy:
        name = typo(name, rng)
        if rng.random() < 0.5:
            name = name.replace(" ", "")
    parts = [rng.choice(RAILS) + name]
    if not messy and rng.random() < 0.35:
        parts.append(f"INV {inv.doc_id}")
    if rng.random() < 0.4:
        parts.append(f"REF{rng.randint(100000, 999999)}")
    return " ".join(parts)


def pay_date(inv: Invoice, rng: random.Random) -> date:
    """Bank value date: the real clearing date plus 0-5 days of bank lag.
    Without a clearing date (no such column), fall back to the due date +/- noise."""
    if inv.clear_date is not None:
        return inv.clear_date + timedelta(days=rng.randint(0, 5))
    return inv.due_date + timedelta(days=rng.randint(-5, 12))


def settle_date(inv: Invoice) -> date:
    return inv.clear_date or inv.due_date


# ---------------------------------------------------------------- scenarios


def build_bank(invoices: list[Invoice], rng: random.Random, use_clear_date: bool) -> list[BankLine]:
    if use_clear_date:
        # The dataset says who paid: open invoices (no clear_date) stay unpaid,
        # paid ones get a payment scenario.
        paid = {k: v for k, v in SCENARIO_WEIGHTS.items() if k != "unpaid"}
        names, weights = list(paid), list(paid.values())
        assigned = {
            inv.doc_id: (rng.choices(names, weights)[0] if inv.clear_date else "unpaid")
            for inv in invoices
        }
    else:
        names = list(SCENARIO_WEIGHTS)
        weights = list(SCENARIO_WEIGHTS.values())
        assigned = {inv.doc_id: rng.choices(names, weights)[0] for inv in invoices}

    lines: list[BankLine] = []

    # multi_invoice: group 2-4 invoices of the same customer + currency into one payment.
    pools: dict[tuple[str, str], list[Invoice]] = {}
    for inv in invoices:
        if assigned[inv.doc_id] == "multi_invoice":
            pools.setdefault((inv.customer_id, inv.currency), []).append(inv)
    for group_invoices in pools.values():
        group_invoices.sort(key=lambda i: (settle_date(i), i.doc_id))
        while len(group_invoices) >= 2:
            k = min(len(group_invoices), rng.randint(2, 4))
            # A bulk payment covers invoices settled within 7 days of the first one.
            first = settle_date(group_invoices[0])
            while k > 1 and (settle_date(group_invoices[k - 1]) - first).days > 7:
                k -= 1
            if k < 2:
                assigned[group_invoices[0].doc_id] = "exact"
                group_invoices[:] = group_invoices[1:]
                continue
            group, group_invoices[:] = group_invoices[:k], group_invoices[k:]
            total = sum((i.amount for i in group), Decimal("0.00"))
            last = max(group, key=settle_date)
            lines.append(BankLine(
                value_date=pay_date(last, rng),
                narration=f"{narration(last, rng, messy=rng.random() < 0.3)} PMT {len(group)} INV",
                amount=total, currency=last.currency,
                doc_ids=[i.doc_id for i in group], case_type="multi_invoice",
            ))
        for leftover in group_invoices:  # a lone invoice becomes a plain exact payment
            assigned[leftover.doc_id] = "exact"

    for inv in invoices:
        case = assigned[inv.doc_id]
        if case in ("unpaid", "multi_invoice"):
            continue
        line = BankLine(
            value_date=pay_date(inv, rng),
            narration=narration(inv, rng, messy=(case == "messy_name")),
            amount=inv.amount, currency=inv.currency,
            doc_ids=[inv.doc_id], case_type=case,
        )
        if case == "bank_fee":
            fee = min(Decimal(rng.choice(["0.50", "2.00", "5.00", "10.00", "15.00", "25.00"])),
                      (inv.amount / 10).quantize(CENT))
            if fee <= 0:
                line.case_type = "exact"
            else:
                line.amount = inv.amount - fee
                line.difference, line.difference_reason = fee, "bank_fee"
        elif case == "partial_payment":
            share = Decimal(rng.randint(20, 90)) / 100
            paid = (inv.amount * share).quantize(CENT, rounding=ROUND_HALF_UP)
            if paid <= 0 or paid >= inv.amount:
                line.case_type = "exact"
            else:
                line.amount = paid
                line.difference, line.difference_reason = inv.amount - paid, "partial_payment"
        lines.append(line)

    # Unrelated noise: deposits, interest, refunds that match no invoice.
    currencies = sorted({i.currency for i in invoices})
    dates = [l.value_date for l in lines] or [date.today()]
    for _ in range(round(len(lines) * UNRELATED_SHARE)):
        tmpl = rng.choice(UNRELATED_NARRATIONS)
        lines.append(BankLine(
            value_date=rng.choice(dates),
            narration=tmpl.format(q=rng.randint(1, 4), n=rng.randint(1000, 9999)),
            amount=Decimal(rng.randint(100, 500_000)) / 100,
            currency=rng.choice(currencies),
        ))

    # Stable bank_refs in statement order.
    lines.sort(key=lambda l: (l.value_date, l.currency, l.amount, l.narration))
    return lines


def validate(invoices: list[Invoice], lines: list[BankLine]) -> None:
    """Fail loudly if the generated truth breaks CLAUDE.md rule 5 or links badly."""
    by_id = {i.doc_id: i for i in invoices}
    used: set[str] = set()
    for n, l in enumerate(lines):
        assert l.amount > 0 and l.amount == l.amount.quantize(CENT), f"line {n}: bad amount {l.amount}"
        if l.case_type == "unrelated":
            assert not l.doc_ids, f"line {n}: unrelated line linked to invoices"
            continue
        assert l.doc_ids, f"line {n}: {l.case_type} line without invoices"
        assert used.isdisjoint(l.doc_ids), f"line {n}: invoice paid twice"
        used.update(l.doc_ids)
        linked = [by_id[d] for d in l.doc_ids]
        assert all(i.currency == l.currency for i in linked), f"line {n}: currency mismatch"
        diff = sum((i.amount for i in linked), Decimal("0.00")) - l.amount
        assert diff == l.difference, f"line {n}: difference {diff} != recorded {l.difference}"
        if diff == 0:
            assert l.difference_reason == "", f"line {n}: reason on a balanced line"
        else:
            assert diff > 0 and l.difference_reason in ("bank_fee", "partial_payment"), \
                f"line {n}: untagged difference {diff}"


# ---------------------------------------------------------------- output


def write_csv(path: Path, header: list[str], rows: list[list[str]]) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--input", required=True, type=Path, help="Kaggle invoice CSV")
    p.add_argument("--amount-col", required=True, help="column holding the invoice amount")
    p.add_argument("--doc-col", default="doc_id")
    p.add_argument("--customer-id-col", default="cust_number")
    p.add_argument("--customer-name-col", default="name_customer")
    p.add_argument("--posting-date-col", default="posting_date")
    p.add_argument("--due-date-col", default="due_in_date")
    p.add_argument("--currency-col", default="invoice_currency", help="'' to use --default-currency")
    p.add_argument("--clear-date-col", default="clear_date",
                   help="payment date column; empty = still open. '' to simulate payments instead")
    p.add_argument("--default-currency", default="USD")
    p.add_argument("--n-invoices", type=int, default=2000, help="invoices to sample (0 = all)")
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--out-dir", type=Path, default=Path("data"))
    p.add_argument("--force", action="store_true", help="overwrite existing outputs")
    args = p.parse_args()

    out = args.out_dir
    targets = {n: out / f"{n}.csv" for n in ("ledger", "bank", "ground_truth")}
    existing = [str(t) for t in targets.values() if t.exists()]
    if existing and not args.force:
        sys.exit(f"error: {existing} already exist. Re-run with --force (FORCE=1) to regenerate.")
    out.mkdir(parents=True, exist_ok=True)

    rng = random.Random(args.seed)
    invoices = load_invoices(args)
    if args.n_invoices and len(invoices) > args.n_invoices:
        invoices = sorted(rng.sample(invoices, args.n_invoices), key=lambda i: i.doc_id)
    if not invoices:
        sys.exit("error: no usable invoices")
    lines = build_bank(invoices, rng, use_clear_date=bool(args.clear_date_col))
    validate(invoices, lines)

    write_csv(targets["ledger"],
              ["doc_id", "customer_id", "customer_name", "amount", "currency", "posting_date", "due_date"],
              [[i.doc_id, i.customer_id, i.customer_name, str(i.amount), i.currency,
                i.posting_date.isoformat(), i.due_date.isoformat()] for i in invoices])
    refs = [f"BNK-{n:06d}" for n in range(1, len(lines) + 1)]
    write_csv(targets["bank"],
              ["bank_ref", "value_date", "narration", "amount", "currency"],
              [[r, l.value_date.isoformat(), l.narration, str(l.amount), l.currency]
               for r, l in zip(refs, lines)])
    write_csv(targets["ground_truth"],
              ["bank_ref", "doc_ids", "case_type", "difference", "difference_reason"],
              [[r, ";".join(l.doc_ids), l.case_type, str(l.difference), l.difference_reason]
               for r, l in zip(refs, lines)])

    counts: dict[str, int] = {}
    for l in lines:
        counts[l.case_type] = counts.get(l.case_type, 0) + 1
    paid = {d for l in lines for d in l.doc_ids}
    print(f"wrote {len(invoices)} ledger rows, {len(lines)} bank lines to {out}/", file=sys.stderr)
    print(f"bank lines by case: {dict(sorted(counts.items()))}; unpaid invoices: {len(invoices) - len(paid)}",
          file=sys.stderr)


if __name__ == "__main__":
    main()
