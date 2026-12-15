#!/usr/bin/env python3
"""
Qualify every reference to a public table/view in the application's raw SQL.

Why: Neon's pooled (PgBouncer) endpoint intermittently hands a session an EMPTY
`search_path`, and it rejects `search_path` in the startup packet
("unsupported startup parameter in options: search_path"), so the setting cannot
be pinned from the client. Any unqualified `FROM checkout_sessions` therefore
fails intermittently with `relation "checkout_sessions" does not exist`.
Prisma's own ORM queries are always emitted schema-qualified, so only the
hand-written `$queryRaw` / `$executeRaw` sites are exposed.

This script rewrites those sites to `public.<object>` and is idempotent.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

OBJECTS = """
_prisma_migrations approval_tickets audit_logs bank_accounts bank_closing_balances
bank_instructions clean_product_transfers corporate_payables customer_payments
customers daily_cleaning_logs dispatches expense_categories expenses
export_documents export_ledger fixed_assets fx_rates imprest_accounts
imprest_transactions investments password_reset_tokens payable_settlements
powder_milling_logs product_clean_prices product_cost_templates
product_waste_nrv_rates products purchase_orders stock_counts stock_purchases
stock_reconciliations supplier_advances suppliers users waste_sales
v_clean_inventory_movements v_corporate_payable_position
v_daily_cleaning_mass_balance v_expense_bucket_monthly v_latest_fx_rate
v_purchase_order_settlement v_stock_purchase_ledger v_supplier_advance_balance
v_waste_inventory_movements v_waste_sale_realisation
""".split()

# Longest first so `v_waste_sale_realisation` wins over a shorter prefix.
ALTERNATION = "|".join(sorted(map(re.escape, OBJECTS), key=len, reverse=True))

# `FROM x`, `JOIN x`, `INTO x`, `UPDATE x`, `TRUNCATE [TABLE] x`
# Case-sensitive on the KEYWORD (this codebase writes SQL keywords in caps) so
# prose and `ON UPDATE CASCADE` are untouched. Skips an existing `public.`
# prefix and a following `(` (subquery).
KEYWORDS = ("FROM", "JOIN", "INTO", "UPDATE", "TRUNCATE")

PATTERNS = [
    re.compile(
        rf"\b({kw})(\s+)"
        rf"(?!(?:public)\s*\.\s*)"
        rf"(\"?(?:{ALTERNATION})\"?)"
        rf"(?!\w)"
    )
    for kw in KEYWORDS
]

# `TRUNCATE TABLE a` -> the TABLE keyword sits between; handle it explicitly.
TRUNCATE_TABLE = re.compile(
    rf"\b(TRUNCATE)(\s+TABLE\s+)"
    rf"(?!(?:public)\s*\.\s*)"
    rf"(\"?(?:{ALTERNATION})\"?)"
    rf"(?!\w)"
)


def transform(text: str) -> tuple[str, int]:
    total = 0

    def repl(m: re.Match[str]) -> str:
        nonlocal total
        total += 1
        return f"{m.group(1)}{m.group(2)}public.{m.group(3)}"

    text = TRUNCATE_TABLE.sub(repl, text)
    for pat in PATTERNS:
        text = pat.sub(repl, text)
    return text, total


def main() -> int:
    root = Path(sys.argv[1] if len(sys.argv) > 1 else "src")
    files = sorted(
        p
        for p in root.rglob("*")
        if p.suffix in {".ts", ".tsx"} and "generated" not in p.parts
    )
    grand = 0
    changed = 0
    for path in files:
        original = path.read_text(encoding="utf-8")
        updated, n = transform(original)
        if n:
            path.write_text(updated, encoding="utf-8")
            changed += 1
            grand += n
            print(f"  {path}: {n}")
    print(f"\n✓ {grand} references qualified across {changed} files")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
