/**
 * ============================================================================
 *  REFERENCE SEQUENCE — one document number, allocated inside the transaction
 *  ---------------------------------------------------------------------------
 *  Every operator-facing document carries a readable reference:
 *
 *      STK-2026-0041   EXP-2026-0117   LOG-2026-0009   JE-2026-000221
 *
 *  The house pattern was `PREFIX-<year>-<count()+1>`, computed OUTSIDE the
 *  transaction. Two things go wrong with that:
 *
 *    1. RACE — two officers saving at once both read `count() = 40`, both try
 *       `…-0041`, and the second insert dies on the UNIQUE index with a raw
 *       `P2002` the operator cannot act on.
 *    2. GAPS — a row deleted or cancelled at the end of the table lowers the
 *       count, so the next document reuses a reference that was already issued
 *       and is already printed on a piece of paper.
 *
 *  `allocateRef()` fixes both. It takes a transaction-scoped advisory lock on
 *  the (table, prefix, year) family, then reads the highest suffix actually
 *  present in the column (`MAX(right(col, width))`) and returns +1. The lock is
 *  released at commit, so the allocation serialises with the insert it belongs
 *  to and nothing else.
 *
 *  `table`, `column` and `prefix` are fixed identifiers supplied by the caller
 *  as literals — never user input — so the interpolated SQL cannot be steered.
 * ============================================================================
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

export interface AllocateRefOptions {
  /** Prefix printed on the document, e.g. `STK`, `LOG`, `JE`. */
  prefix: string;
  /** Physical table name (fixed literal — not user input). */
  table: string;
  /** The reference column on that table (fixed literal). */
  column: string;
  /** Zero-padded suffix width. Defaults to 4. */
  width?: number;
  /** Year segment. Defaults to the current UTC year. */
  year?: number;
}

/**
 * Allocate the next reference for a document family, safely under concurrency.
 * MUST be called inside the same transaction as the insert that uses it, so
 * the advisory lock spans the read and the write.
 */
export async function allocateRef(db: Db, options: AllocateRefOptions): Promise<string> {
  const { prefix, table, column, width = 4 } = options;
  const year = options.year ?? new Date().getUTCFullYear();

  // Serialise allocation within this family for the life of the transaction.
  // `$executeRawUnsafe` because `pg_advisory_xact_lock` returns `void`, which
  // Prisma's raw reader cannot deserialise.
  await db.$executeRawUnsafe(
    `SELECT pg_advisory_xact_lock(hashtext($1))`,
    `ref:${table}:${prefix}:${year}`,
  );

  const likePrefix = `${prefix}-${year}-%`;
  const rows = await db.$queryRawUnsafe<Array<{ max_suffix: number | string | null }>>(
    `SELECT COALESCE(MAX(CAST(RIGHT(${column}, ${Number(width)}) AS INTEGER)), 0) AS max_suffix
       FROM public.${table}
      WHERE ${column} LIKE $1`,
    likePrefix,
  );
  const current = Number(rows[0]?.max_suffix ?? 0);
  const next = Number.isFinite(current) && current > 0 ? current + 1 : 1;

  return `${prefix}-${year}-${String(next).padStart(width, '0')}`;
}
