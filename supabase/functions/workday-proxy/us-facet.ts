// COPY of the facet types and findUsCountryFacet from src/lib/workday-posting.ts, for the same
// reason as keyword-filter.ts here. src/lib/workday-walk.test.ts fails when they drift.

/** One facet block from the search response's `facets` array.
 *
 * The shape is recursive because some tenants group their location facets: Procter & Gamble and
 * Caterpillar both serve a `locationMainGroup` facet whose *values* are themselves facets
 * (`locationCountry`, `locationRegionStateProvince`, `locations`) rather than selectable values.
 * A non-recursive reader sees no country facet on those boards at all. */
export interface WorkdayFacet {
  facetParameter?: string;
  descriptor?: string;
  values?: WorkdayFacetValue[];
}

export interface WorkdayFacetValue {
  id?: string;
  descriptor?: string;
  count?: number;
  /** Present when this "value" is really a nested facet — see the note on `WorkdayFacet`. */
  facetParameter?: string;
  values?: WorkdayFacetValue[];
}

/** Workday's reference id for the United States, observed identically on every tenant tried
 * (Target, General Motors, Caterpillar, Procter & Gamble) — these ids are Workday-global
 * constants rather than per-tenant values. Matched by id first, with the descriptor as a fallback
 * in case a tenant ever carries a different one. */
export const US_COUNTRY_FACET_ID = "bc33aa3152ec42d4995f4791a106ed09";

const US_COUNTRY_DESCRIPTOR = "united states of america";

/** Finds the country facet and its United States value in a search response.
 *
 * The facet *parameter name* is not stable across tenants — Procter & Gamble and Caterpillar call
 * it `locationCountry`, General Motors and Target call it `Location_Country`, and sending the
 * wrong one is a 400 rather than a silently ignored filter. So it is discovered from the response
 * instead of configured, which also means a tenant using some third spelling keeps working.
 *
 * Returns null when the board exposes no country facet at all, which is the normal case for a
 * single-country board — the caller then simply doesn't filter. */
export function findUsCountryFacet(
  facets: (WorkdayFacet | WorkdayFacetValue)[] | undefined
): { parameter: string; id: string } | null {
  for (const facet of facets ?? []) {
    const parameter = facet.facetParameter;
    const values = facet.values ?? [];

    if (parameter && /country/i.test(parameter)) {
      const value = values.find(
        (v) => v.id === US_COUNTRY_FACET_ID || v.descriptor?.trim().toLowerCase() === US_COUNTRY_DESCRIPTOR
      );
      if (value?.id) return { parameter, id: value.id };
    }

    // Recurse only into values that are themselves facets, so a board with a country named
    // "United States of America" among ordinary values can't be mistaken for a nested group.
    const nested = findUsCountryFacet(values.filter((v) => v.facetParameter || v.values));
    if (nested) return nested;
  }
  return null;
}
