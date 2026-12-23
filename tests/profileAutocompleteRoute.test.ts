import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';

vi.mock('../src/services/geocodingService', () => ({
  autocompleteAddress: vi.fn().mockResolvedValue([
    { id: 'east', label: 'Ghatkopar East, Mumbai, India', line1: 'Ghatkopar East', city: 'Mumbai', lat: 19.086, lng: 72.908 },
  ]),
  resolveDeliveryAddress: vi.fn(),
}));

import { createApp } from '../src/app';

describe('signup address autocomplete', () => {
  it('allows unauthenticated signup autocomplete and returns server-derived coordinates', async () => {
    const response = await request(createApp())
      .post('/api/profile/autocomplete')
      .send({ text: 'Ghatkopar' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      suggestions: [{
        id: 'east', label: 'Ghatkopar East, Mumbai, India', line1: 'Ghatkopar East',
        city: 'Mumbai', lat: 19.086, lng: 72.908,
      }],
    });
  });
});
