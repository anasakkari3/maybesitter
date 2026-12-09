import type { FootballClub, FootballFixture } from '../../api/schemas/football';

/**
 * What a match is called on the football settings screen: `"<home> – <away>"`,
 * both sides under their names in the active language when both are curated
 * clubs, and both under the provider's names otherwise — never one of each
 * (V3-F29-03).
 *
 * The same rule as `fixtureTitle` in `lib/football/clubs.ts`, which the server
 * uses to write the commitment's title -- so this row, the calendar entry and
 * Today name a match the same way. It is repeated here rather than imported
 * because the app cannot import server code; the curated names come from the
 * same list, sent by the same route.
 */
export function fixtureTitle(
  fixture: Pick<FootballFixture, 'homeTeamId' | 'awayTeamId' | 'homeTeamName' | 'awayTeamName'>,
  clubs: readonly FootballClub[],
  lang: 'ar' | 'he' | 'en',
): string {
  const clubOf = (teamId: string | undefined) => (teamId ? clubs.find((candidate) => candidate.providerTeamId === teamId) : undefined);
  const home = clubOf(fixture.homeTeamId);
  const away = clubOf(fixture.awayTeamId);
  // One language per title (V3-F29-03): both curated, or both the provider's.
  if (home && away) return `${home.names[lang]} – ${away.names[lang]}`;
  return `${fixture.homeTeamName} – ${fixture.awayTeamName}`;
}
