'use server';

import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import { requireActionSession } from '@/lib/session';
import { alertCount, reportRef } from '@/lib/farm-daily-report';
import { loadFarmDayInput } from '@/lib/queries/farm-daily-report';
import { buildDailyReportPayload } from '@/lib/farm-daily-report';
import { recordAuditLog } from '@/services/audit-service';
import { resolveFarmScope, scopeIncludes } from '@/lib/farm-scope';

export interface FarmReportState {
  error?: string;
  ok?: boolean;
  message?: string;
  reportId?: string;
  reportRef?: string;
}

/**
 * Generate (and freeze) the farm daily report for one day.
 *
 * Permission: `farm.read` — the Farm Manager records the day and may issue its
 * report; the CFO/Director can regenerate it. No financial amount is posted by
 * this action: it only freezes what the ledger already says. A re-run for the
 * same day creates a new version and supersedes the old one — the earlier
 * report is kept, never deleted or rewritten in place.
 */
export async function generateFarmDailyReportAction(_prev: FarmReportState, formData: FormData): Promise<FarmReportState> {
  let session;
  try {
    session = await requireActionSession('farm.read');
  } catch (e) {
    return { error: (e as Error).message };
  }

  const reportDate = String(formData.get('reportDate') ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(reportDate) || Number.isNaN(new Date(`${reportDate}T00:00:00Z`).getTime())) {
    return { error: 'Pick a valid reporting date.' };
  }
  // A future day has nothing to report — refuse it rather than freeze a blank.
  if (reportDate > new Date().toISOString().slice(0, 10)) {
    return { error: 'That date is in the future — a daily report can only be issued for a day that has happened.' };
  }
  const siteId = String(formData.get('farmSiteId') ?? '').trim() || null;
  const notes = String(formData.get('notes') ?? '').trim() || null;

  // SITE SCOPE, enforced server-side.
  //
  // This action accepts `farmSiteId` from the form and only checked
  // `farm.read`, so a manager assigned to Kano could generate — and freeze into
  // the archive — a report for Abuja simply by changing the hidden field. The
  // download route already scopes; the WRITE must scope too, or an unauthorised
  // manager can plant a frozen (immutable) report in another site's archive.
  try {
    const scope = await resolveFarmScope(session);
    if (!scope.allSites) {
      if (!siteId) {
        // A scoped manager may still run the consolidated view, but only across
        // the sites they are actually assigned — never "all sites".
        return { error: 'Choose one of your assigned farm sites — a consolidated report is not available to your account.' };
      }
      if (!scopeIncludes(scope, siteId)) {
        return { error: 'That farm site is not one of your assigned sites.' };
      }
    }
    // The site must exist and be active: a drafted id would otherwise create a
    // report bound to a non-existent site.
    if (siteId) {
      const site = await db.farmSite.findUnique({ where: { id: siteId }, select: { id: true, isActive: true } });
      if (!site || !site.isActive) return { error: 'That farm site does not exist or is no longer active.' };
    }
  } catch (e) {
    return { error: (e as Error).message.slice(0, 200) };
  }

  try {
    const input = await loadFarmDayInput(reportDate, siteId);
    const payload = buildDailyReportPayload(input);
    const dayStart = new Date(`${reportDate}T00:00:00.000Z`);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCDate(dayEnd.getUTCDate() + 1);

    const created = await db.$transaction(async (tx) => {
      // Serialise two people generating the same day at once: the next version
      // number is read and taken inside the lock.
      // `$executeRawUnsafe`, not `$queryRawUnsafe`: pg_advisory_xact_lock
      // returns `void`, which Prisma's raw reader cannot deserialize.
      await tx.$executeRawUnsafe(
        `SELECT pg_advisory_xact_lock(hashtext($1))`,
        `farm_daily_report:${reportDate}:${siteId ?? 'ALL'}`,
      );
      const prior = await tx.farmDailyReport.findMany({
        where: { reportDate: { gte: dayStart, lt: dayEnd }, farmSiteId: siteId },
        orderBy: { version: 'desc' },
        select: { id: true, version: true, status: true },
      });
      const version = (prior[0]?.version ?? 0) + 1;

      // Supersede every earlier version of the same day/site. The old report
      // stays fully readable — it is marked, not removed.
      for (const p of prior.filter((r) => r.status === 'GENERATED')) {
        await tx.farmDailyReport.update({ where: { id: p.id }, data: { status: 'SUPERSEDED' } });
      }

      const row = await tx.farmDailyReport.create({
        data: {
          reportRef: reportRef(reportDate, version),
          reportDate: dayStart,
          version,
          status: 'GENERATED',
          farmSiteId: siteId,
          siteLabel: input.siteLabel,
          totalIntakeHeads: payload.headline.intakeHeads,
          closingBirds: payload.headline.closingBirds,
          totalMortality: payload.headline.mortality,
          totalCulled: payload.headline.culled,
          feedConsumedKg: payload.feedVet.feedConsumedKg,
          eggsCollected: payload.eggs.collected,
          goodSalableEggs: payload.eggs.goodSalable,
          henDayPct: payload.eggs.avgHenDayPct,
          gateSalesNgn: payload.cash.gateSalesNgn,
          farmExpensesNgn: payload.cash.farmExpensesNgn,
          biologicalValueNgn: payload.valuation.biologicalAssetsNgn,
          eggRoomValueNgn: payload.valuation.eggRoomStockNgn,
          alertCount: alertCount(payload),
          payload: payload as never,
          preparedByName: null,
          generatedById: session.userId,
          supersededById: prior.find((r) => r.status === 'GENERATED')?.id ?? null,
          notes,
        },
        select: { id: true, reportRef: true },
      });

      await recordAuditLog(tx, {
        actorId: session.userId,
        actorRole: session.role as never,
        entityType: 'FARM_DAILY_REPORT',
        entityId: row.id,
        action: 'GENERATE',
        after: {
          reportRef: row.reportRef,
          reportDate,
          version,
          closingBirds: payload.headline.closingBirds,
          alerts: payload.alerts.length,
        },
      });

      return row;
    });

    revalidatePath('/farm/daily-report');
    revalidatePath('/farm');
    return { ok: true, message: `Daily report ${created.reportRef} generated.`, reportId: created.id, reportRef: created.reportRef };
  } catch (e) {
    return { error: (e as Error).message.slice(0, 300) };
  }
}
