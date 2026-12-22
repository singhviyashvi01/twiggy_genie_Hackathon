import { describe, expect, it, vi } from 'vitest';
import { calculateEta } from '../src/services/etaService';
import { autocompleteAddress, resolveDeliveryAddress } from '../src/services/geocodingService';
import { matchesEtaFilter } from '../src/services/catalogService';

describe('delivery address geocoding', () => {
  it('returns up to five India autocomplete suggestions with exact coordinates', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ features: [
        { properties: { place_id: 'east', formatted: 'Ghatkopar East, Mumbai, India', address_line1: 'Ghatkopar East', city: 'Mumbai', lat: 19.086, lon: 72.908 } },
        { properties: { place_id: 'west', formatted: 'Ghatkopar West, Mumbai, India', address_line1: 'Ghatkopar West', city: 'Mumbai', lat: 19.089, lon: 72.904 } },
      ] }),
    }) as unknown as typeof fetch;
    const suggestions = await autocompleteAddress('Ghatkopar', 'test-key', fetchMock);
    expect(suggestions).toHaveLength(2);
    expect(suggestions[0]).toMatchObject({ label: 'Ghatkopar East, Mumbai, India', city: 'Mumbai', lat: 19.086, lng: 72.908 });
    const requestUrl = String((fetchMock as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(requestUrl).toContain('/autocomplete');
    expect(requestUrl).toContain('filter=countrycode%3Ain');
    expect(requestUrl).toContain('limit=5');
  });

  it('persists only coordinates supplied by a selected suggestion', async () => {
    const address = await resolveDeliveryAddress({ line1: 'Ghatkopar East, Mumbai, India', city: 'Mumbai', lat: 19.086, lng: 72.908 });
    expect(address).toMatchObject({ line1: 'Ghatkopar East, Mumbai, India', city: 'Mumbai', lat: 19.086, lng: 72.908 });
    await expect(resolveDeliveryAddress({ line1: 'Ghatkopar', city: 'Mumbai' }))
      .rejects.toMatchObject({ code: 'AddressCoordinatesRequired', statusCode: 422 });
  });

  it('reports autocomplete provider failures and malformed results', async () => {
    const empty = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ features: [{ properties: { formatted: 'invalid' } }] }) }) as unknown as typeof fetch;
    expect(await autocompleteAddress('Ghatkopar', 'test-key', empty)).toEqual([]);

    const failure = vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }) as unknown as typeof fetch;
    await expect(autocompleteAddress('Ghatkopar', 'test-key', failure))
      .rejects.toMatchObject({ code: 'GeocodingUnavailable', statusCode: 502 });
  });

  it('keeps ETA server-derived and blocks missing coordinates', () => {
    const calculated = calculateEta(12, { lat: 19.076, lng: 72.8777 }, { lat: 19.086, lng: 72.8877 });
    const missing = calculateEta(12, { lat: 19.076, lng: 72.8777 }, null);
    expect(calculated.etaMinutes).toBeGreaterThan(12);
    expect(missing.etaMinutes).toBeNull();
    expect(matchesEtaFilter(calculated, 30)).toBe(true);
    expect(matchesEtaFilter({ ...calculated, etaMinutes: 31 }, 30)).toBe(false);
    expect(matchesEtaFilter(missing, 30)).toBe(false);
  });
});
