import { describe, expect, it } from '@jest/globals';
import { fixtureTitle } from '../fixtureTitle';
import type { FootballClub } from '../../../api/schemas/football';

/** V3-F29-03: «ريال مدريد – RC Celta de Vigo» mixed two languages in one title. */
const CLUBS = [
  { clubId: 'barcelona', providerTeamId: '81', competition: 'PD', names: { ar: 'برشلونة', he: 'ברצלונה', en: 'FC Barcelona' } },
  { clubId: 'real-madrid', providerTeamId: '86', competition: 'PD', names: { ar: 'ريال مدريد', he: 'ריאל מדריד', en: 'Real Madrid CF' } },
] as unknown as FootballClub[];

describe('a match title is in one language', () => {
  it('names both curated clubs in the chosen language', () => {
    expect(fixtureTitle({ homeTeamId: '81', homeTeamName: 'FC Barcelona', awayTeamId: '86', awayTeamName: 'Real Madrid CF' }, CLUBS, 'ar'))
      .toBe('برشلونة – ريال مدريد');
  });

  it('keeps both provider names when one side is not curated', () => {
    expect(fixtureTitle({ homeTeamId: '86', homeTeamName: 'Real Madrid CF', awayTeamId: '558', awayTeamName: 'RC Celta de Vigo' }, CLUBS, 'ar'))
      .toBe('Real Madrid CF – RC Celta de Vigo');
    expect(fixtureTitle({ homeTeamId: '851', homeTeamName: 'Club Brugge KV', awayTeamId: '81', awayTeamName: 'FC Barcelona' }, CLUBS, 'he'))
      .toBe('Club Brugge KV – FC Barcelona');
  });
});
