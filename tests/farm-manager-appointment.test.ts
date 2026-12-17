import { describe, expect, it } from 'vitest';

import { resolvePrimaryFarmSite } from '@/lib/farm-manager-appointment';

const KANO = { id: '11111111-1111-4111-8111-111111111111', siteCode: 'FRM-KANO-01' };
const ABUJA = { id: '22222222-2222-4222-8222-222222222222', siteCode: 'FRM-ABUJA-01' };

describe('resolvePrimaryFarmSite', () => {
  it('takes the site chosen on the form when it is an active site', () => {
    expect(resolvePrimaryFarmSite(KANO.id, [KANO, ABUJA])).toEqual({ ok: true, siteId: KANO.id, source: 'FORM' });
  });

  it('fills in the primary automatically when there is exactly one active site', () => {
    expect(resolvePrimaryFarmSite('', [KANO])).toEqual({ ok: true, siteId: KANO.id, source: 'ONLY_ACTIVE_SITE' });
    expect(resolvePrimaryFarmSite(undefined, [KANO])).toEqual({ ok: true, siteId: KANO.id, source: 'ONLY_ACTIVE_SITE' });
    expect(resolvePrimaryFarmSite(null, [KANO])).toEqual({ ok: true, siteId: KANO.id, source: 'ONLY_ACTIVE_SITE' });
  });

  it('refuses to guess when several sites exist and none was chosen', () => {
    const res = resolvePrimaryFarmSite('', [KANO, ABUJA]);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/needs a primary farm site/);
  });

  it('rejects a site id that is not an active farm site', () => {
    const res = resolvePrimaryFarmSite('99999999-9999-4999-8999-999999999999', [KANO, ABUJA]);
    expect(res).toEqual({ ok: false, error: 'Invalid primary farm site.' });
  });

  it('reports the missing site rather than the missing choice when no site exists', () => {
    const res = resolvePrimaryFarmSite(KANO.id, []);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/No active farm site exists/);
  });

  it('ignores whitespace in the submitted value', () => {
    expect(resolvePrimaryFarmSite(`  ${ABUJA.id}  `, [KANO, ABUJA])).toEqual({ ok: true, siteId: ABUJA.id, source: 'FORM' });
    expect(resolvePrimaryFarmSite('   ', [KANO, ABUJA]).ok).toBe(false);
  });
});
