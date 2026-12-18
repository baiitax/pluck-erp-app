/**
 * ============================================================================
 *  ACCOUNTING MODULE — shared types
 *  ---------------------------------------------------------------------------
 *  Every accounting engine imports its shapes from here so the chart-of-
 *  accounts codes, journal leg contract and division helper stay in one place.
 * ============================================================================
 */

import type { BusinessDivision } from '@/generated/prisma/enums';
import type { JournalEntryType, JournalApprovalStatus } from '@/generated/prisma/enums';

export type { BusinessDivision, JournalEntryType, JournalApprovalStatus };

export const DIVISIONS: readonly BusinessDivision[] = ['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'] as const;

export const DIVISION_LABEL: Record<BusinessDivision, string> = {
  AGRO_EXPORT: 'Agro Export',
  POULTRY_FARM: 'Poultry Farm',
  CORPORATE_HQ: 'Corporate HQ',
};

/** One side of a journal. `glCode` is the chart-of-accounts code, not the UUID. */
export interface AccountingLeg {
  glCode: string;
  side: 'DEBIT' | 'CREDIT';
  amountNgn: string | number;
  memo?: string | null;
  /** Divisional tag for this specific line. Defaults to the entry's division. */
  division?: BusinessDivision;
  farmSiteId?: string | null;
  customerId?: string | null;
  supplierId?: string | null;
  taxCodeId?: string | null;
}

/** A journal the posting engine is asked to write. */
export interface JournalDraft {
  /** Posting date (YYYY-MM-DD). */
  entryDate: string;
  memo: string;
  /** Domain entity that produced the entry, e.g. 'VENDOR_BILL'. */
  sourceType: string;
  sourceId?: string | null;
  /** Default division; a leg can override it. */
  division?: BusinessDivision;
  journalType?: JournalEntryType;
  approvalStatus?: JournalApprovalStatus;
  referenceNo?: string | null;
  attachmentUrl?: string | null;
  isAutoReversing?: boolean;
  autoReverseDate?: string | null;
  recurringTemplateId?: string | null;
  createdById?: string | null;
  approvedById?: string | null;
  approvedAt?: Date | null;
  controlOverrideReason?: string | null;
  legs: readonly AccountingLeg[];
}

export interface PostedJournalResult {
  id: string;
  entryRef: string;
  entryDate: string;
  debitNgn: string;
  creditNgn: string;
  journalType: JournalEntryType;
  approvalStatus: JournalApprovalStatus;
}

/** The canonical chart-of-accounts codes referenced by the engines/pages. */
export const GL_CODE = {
  CASH_ON_HAND: '1010',
  BANK_CORPORATE: '1130',
  RECEIVABLES_EXPORT: '1210',
  RECEIVABLES_DOMESTIC: '1220',
  SUPPLIER_ADVANCES: '1310',
  INPUT_VAT: '1350',
  WHT_RECEIVABLE: '1360',
  INVENTORY_RAW: '1410',
  INVENTORY_WIP: '1420',
  INVENTORY_FINISHED: '1430',
  FIXED_ASSET_LAND: '1610',
  FIXED_ASSET_PLANT: '1620',
  FIXED_ASSET_VEHICLE: '1630',
  ACCUM_DEPRECIATION: '1690',
  INVESTMENTS: '1710',
  PAYABLES_TRADE: '2110',
  PAYABLES_CORPORATE: '2210',
  VAT_OUTPUT: '2310',
  WHT_PAYABLE: '2320',
  PAYE_PAYABLE: '2330',
  ACCRUED_EXPENSES: '2410',
  SHARE_CAPITAL: '3110',
  RETAINED_EARNINGS: '3120',
  DIRECTOR_DRAWS: '3130',
  EXPORT_SALES: '4110',
  LOCAL_SALES: '4120',
  SERVICE_REVENUE: '4150',
  STORAGE_REVENUE: '4160',
  OTHER_INCOME: '4190',
  COGS_EXPORT: '5110',
  FREIGHT_LOGISTICS: '5120',
  SALARIES: '5210',
  RENT: '5220',
  DIESEL_POWER: '5230',
  PROFESSIONAL_FEES: '5240',
  INSURANCE: '5250',
  DEPRECIATION: '5310',
  BANK_CHARGES: '6210',
  FX_GAIN_LOSS: '7110',
  // Poultry division codes (already seeded 0016-0018)
  FARM_CASH: '1110',
  FARM_RECEIVABLES: '1120',
  FEED_STORE: '1440',
  VET_STORE: '1450',
  EGG_ROOM: '1470',
  BIOLOGICAL_GROWING: '1550',
  BIOLOGICAL_LAYERS: '1560',
  BIOLOGICAL_AMORT: '1569',
  FARM_PAYABLES: '2110',
  EGG_SALES: '4130',
  BIRD_MANURE: '4140',
  POULTRY_COGS: '5130',
  ABNORMAL_MORTALITY: '5140',
  FARM_OVERHEAD: '6120',
} as const;
