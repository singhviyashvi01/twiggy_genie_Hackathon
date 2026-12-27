export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type City = 'Bengaluru' | 'Mumbai' | 'Delhi' | 'Hyderabad' | 'Pune' | 'Chennai';
export const supportedCities: City[] = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Pune', 'Chennai'];
export const foodPreferenceOptions = ['Biryani', 'Chinese', 'Desserts', 'Healthy', 'North Indian', 'Seafood', 'South Indian', 'Street Food'] as const;

export interface User {
  id: string; email: string; name?: string; city: string; diet: Diet; allergens: string[];
  defaultBudget: number; foodPreferences: string[]; address?: { label?: string | null; line1?: string | null; city: string; lat?: number | null; lng?: number | null };
}
export interface Dish { id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[]; price: number; prep_minutes: number; spice_level: number; rating: number; }
export interface Restaurant { id: string; name: string; city: string; cuisine: string; description: string; rating: number; price_band: number; is_open: boolean; }
export interface SearchResult { restaurant: Restaurant; eta: { etaMinutes: number | null; distanceKm: number | null; travelMinutes: number | null; blockingIssue?: string | null }; dishes?: Dish[] }
export interface Cart { id: string; restaurantId: string; restaurant: Restaurant; items: Array<{ dishId: string; name: string; quantity: number; unitPrice: number; lineTotal: number; prepMinutes: number }>; subtotal: number; eta: { etaMinutes: number | null; blockingIssue?: string | null } }
export interface Preview { confirmationId: string; expiresAt: string; items: Array<{ dishId: string; name: string; quantity: number; unitPrice: number; lineTotal: number }>; total: number; subtotal: number; deliveryFee: number; etaMinutes: number; deliveryAddress: { city: string } }
export interface Order { orderId: string; status: string; total: number; items: Array<{ dishId: string; name: string; quantity: number; unitPrice: number; lineTotal: number }>; restaurantSnapshot: Restaurant; statusHistory: Array<{ status: string; at: string }>; etaMinutes: number; }
export interface ToolResult { tool: string; ok: boolean; data?: any }
export type MysteryMode = 'random' | 'taste' | 'budget';
export interface MysteryResult {
  mode: MysteryMode;
  restaurant: Restaurant;
  eta: { etaMinutes: number | null; distanceKm?: number | null; travelMinutes?: number | null; blockingIssue?: string | null };
  dishes: Dish[];
}
export interface GroupMember { userId: string; name: string; diet: Diet; allergens: string[]; city: string; defaultBudget: number; }
export interface GroupOrderItem { itemId: string; dishId: string; name: string; quantity: number; unitPrice: number; lineTotal: number; addedByUserId: string; addedByName: string; }
export interface GroupOrder { id: string; restaurantId: string | null; restaurant: Restaurant | null; members: GroupMember[]; items: GroupOrderItem[]; total: number; status: string; }
export interface GroupPreview extends Preview { restaurant: Restaurant; members: GroupMember[]; }

const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(/\/$/, '');

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem('twiggy_token');
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const details = Array.isArray(body.details)
      ? body.details.map((detail: { path?: unknown; message?: unknown }) => {
        const path = Array.isArray(detail.path) && detail.path.length > 0 ? `${detail.path.join('.')} ` : '';
        return `${path}${String(detail.message || 'is invalid')}`;
      }).join('; ')
      : '';
    throw new Error(details ? `${body.message || body.error || 'Request failed'}: ${details}` : (body.message || body.error || 'Something went wrong'));
  }
  return body as T;
}

export const api = {
  get token() { return localStorage.getItem('twiggy_token'); },
  async login(email: string, password: string) { const result = await request<{ token: string; user: User }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }); localStorage.setItem('twiggy_token', result.token); return result.user; },
  async signup(payload: Record<string, unknown>) { const result = await request<{ token: string; user: User }>('/api/auth/signup', { method: 'POST', body: JSON.stringify(payload) }); localStorage.setItem('twiggy_token', result.token); return result.user; },
  logout() { localStorage.removeItem('twiggy_token'); },
  me: () => request<{ user: User }>('/api/auth/me'),
  autocompleteAddress: (text: string, signal?: AbortSignal) => request<{ suggestions: Array<{ id: string; label: string; line1: string; city: string; lat: number; lng: number }> }>('/api/profile/autocomplete', { method: 'POST', body: JSON.stringify({ text }), signal }),
  updateProfile: (payload: Partial<User> & { budget?: number }) => request<{ user: User }>('/api/profile', { method: 'PATCH', body: JSON.stringify(payload) }),
  search: (params: string) => request<{ restaurants: SearchResult[]; count: number }>(`/api/restaurants?${params}`),
  menu: (id: string, params = '') => request<{ restaurant: Restaurant; dishes: Dish[] }>(`/api/restaurants/${id}/menu${params ? `?${params}` : ''}`),
  cart: () => request<{ cart: Cart | null }>('/api/cart'),
  add: (dishId: string, quantity: number) => request<{ cart: Cart }>('/api/cart/items', { method: 'POST', body: JSON.stringify({ dishId, quantity }) }),
  update: (dishId: string, quantity: number) => request<{ cart: Cart }>(`/api/cart/items/${dishId}`, { method: 'PATCH', body: JSON.stringify({ quantity }) }),
  remove: (dishId: string) => request<{ cart: Cart | null }>(`/api/cart/items/${dishId}`, { method: 'DELETE' }),
  preview: () => request<Preview>('/api/orders/preview', { method: 'POST', body: '{}' }),
  place: (confirmationId: string) => request<{ order: Order }>('/api/orders/place', { method: 'POST', body: JSON.stringify({ confirmationId }) }),
  orders: () => request<{ orders: Order[] }>('/api/orders'),
  track: (id: string) => request<{ order: Order }>(`/api/orders/${id}`),
  cancel: (id: string) => request<{ order: Order }>(`/api/orders/${id}/cancel`, { method: 'POST', body: '{}' }),
  simulate: (id: string) => request<{ order: Order }>(`/api/orders/${id}/simulate`, { method: 'POST', body: '{}' }),
  chat: (message: string, conversationId?: string, signal?: AbortSignal) => request<{ conversationId: string; reply: string; activities: Array<{ tool: string; ok: boolean }>; toolResults: ToolResult[]; user?: User }>('/api/agent/chat', { method: 'POST', body: JSON.stringify({ message, ...(conversationId ? { conversationId } : {}) }), signal }),
  mysteryRestaurant: (mode: MysteryMode, conversationId?: string) => request<{ conversationId: string; reply: string; mystery: MysteryResult }>('/api/agent/mystery-restaurant', { method: 'POST', body: JSON.stringify({ mode, ...(conversationId ? { conversationId } : {}) }) }),
  resetConversation: (conversationId: string) => request<void>(`/api/agent/conversations/${conversationId}`, { method: 'DELETE' }),
  createGroupOrder: () => request<{ groupId: string; shareToken: string; group: GroupOrder }>('/api/group-orders', { method: 'POST', body: '{}' }),
  joinGroupOrder: (shareToken: string) => request<{ group: GroupOrder }>(`/api/group-orders/${encodeURIComponent(shareToken)}/join`, { method: 'POST', body: '{}' }),
  groupOrder: (shareToken: string) => request<{ group: GroupOrder }>(`/api/group-orders/${encodeURIComponent(shareToken)}`),
  groupCompatibleRestaurants: (shareToken: string) => request<{ restaurants: Array<{ restaurant: Restaurant; compatibleDishCount: number }> }>(`/api/group-orders/${encodeURIComponent(shareToken)}/compatible-restaurants`),
  previewGroup: (shareToken: string) => request<GroupPreview>(`/api/group-orders/${encodeURIComponent(shareToken)}/preview`, { method: 'POST', body: '{}' }),
  placeGroup: (shareToken: string, confirmationId: string) => request<{ order: Order }>(`/api/group-orders/${encodeURIComponent(shareToken)}/place`, { method: 'POST', body: JSON.stringify({ confirmationId }) }),
  addGroupItem: (shareToken: string, dishId: string, quantity: number) => request<{ group: GroupOrder }>(`/api/group-orders/${encodeURIComponent(shareToken)}/items`, { method: 'POST', body: JSON.stringify({ dishId, quantity }) }),
  updateGroupItem: (shareToken: string, itemId: string, quantity: number) => request<{ group: GroupOrder }>(`/api/group-orders/${encodeURIComponent(shareToken)}/items/${encodeURIComponent(itemId)}`, { method: 'PATCH', body: JSON.stringify({ quantity }) }),
  removeGroupItem: (shareToken: string, itemId: string) => request<{ group: GroupOrder }>(`/api/group-orders/${encodeURIComponent(shareToken)}/items/${encodeURIComponent(itemId)}`, { method: 'DELETE' }),
};
