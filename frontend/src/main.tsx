import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { api, Cart, Diet, Dish, foodPreferenceOptions, Order, Preview, Restaurant, SearchResult, supportedCities, ToolResult, User } from './api';
import { runChatRequest } from './chatRequest';
import './styles.css';

const diets: Diet[] = ['veg', 'jain', 'eggetarian', 'nonveg'];
const allergenOptions = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'];

function money(value: number) { return `₹${value.toLocaleString('en-IN')}`; }
function initials(user?: User | null) { return (user?.name || user?.email || 'T').slice(0, 1).toUpperCase(); }

function AuthScreen({ onAuth }: { onAuth: (user: User) => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [form, setForm] = useState({ email: '', password: '', name: '', city: 'Bengaluru', diet: 'veg' as Diet, budget: '500', allergens: [] as string[], foodPreferences: [] as string[] });
  const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [addressLine1, setAddressLine1] = useState('');
  const [addressLat, setAddressLat] = useState(''); const [addressLng, setAddressLng] = useState('');
  const [suggestions, setSuggestions] = useState<Array<{ id: string; label: string; line1: string; city: string; lat: number; lng: number }>>([]);
  const [autocompleteBusy, setAutocompleteBusy] = useState(false); const [autocompleteError, setAutocompleteError] = useState('');
  const selectedAddressText = useRef('');
  useEffect(() => {
    if (mode !== 'signup' || addressLine1.trim().length < 3 || addressLine1.trim() === selectedAddressText.current) {
      setSuggestions([]); setAutocompleteError(''); return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setAutocompleteBusy(true); setAutocompleteError('');
      try {
        const result = await api.autocompleteAddress(addressLine1.trim(), controller.signal);
        setSuggestions(result.suggestions);
        if (result.suggestions.length === 0) setAutocompleteError('No matching addresses found in India.');
      } catch (e) {
        if (!controller.signal.aborted) setAutocompleteError(e instanceof Error ? e.message : 'Address suggestions are unavailable');
      } finally { if (!controller.signal.aborted) setAutocompleteBusy(false); }
    }, 350);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [mode, addressLine1]);
  async function submit(event: FormEvent) {
    event.preventDefault(); setError(''); setBusy(true);
    try {
      const user = mode === 'login' ? await api.login(form.email, form.password) : await api.signup({
        ...form, budget: Number(form.budget), password: form.password,
        ...(addressLine1 && addressLat && addressLng ? { address: { label: 'Home', line1: addressLine1, city: form.city, lat: Number(addressLat), lng: Number(addressLng) } } : {}),
      });
      onAuth(user);
    }
    catch (e) { setError(e instanceof Error ? e.message : 'Unable to continue'); } finally { setBusy(false); }
  }
  return <main className="auth-shell"><section className="auth-visual"><div className="brand"><span className="brand-mark">✦</span> Twiggy <em>Genie</em></div><div className="auth-copy"><span className="eyebrow">YOUR TABLE, REIMAGINED</span><h1>Good food,<br /><i>thoughtfully</i> chosen.</h1><p>Your personal food companion for cravings, constraints and everything in between.</p><div className="trust-row"><span>✦ Policy-aware</span><span>◌ Real-time menus</span><span>⌁ Safe checkout</span></div></div><div className="orb orb-one" /><div className="orb orb-two" /></section><section className="auth-panel"><div className="auth-card"><div className="mobile-brand brand"><span className="brand-mark">✦</span> Twiggy <em>Genie</em></div><span className="eyebrow">{mode === 'login' ? 'WELCOME BACK' : 'JOIN THE TABLE'}</span><h2>{mode === 'login' ? 'Good to see you.' : 'Make every meal count.'}</h2><p className="muted">{mode === 'login' ? 'Sign in to pick up where you left off.' : 'Create your profile and let Twiggy do the searching.'}</p><form onSubmit={submit} className="stack-form">
    {mode === 'signup' && <label>Your name<input required value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Aarav Mehta" /></label>}
    <label>Email address<input required type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} placeholder="you@example.com" /></label>
    <label>Password<input required minLength={12} type="password" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} placeholder="12+ characters" /></label>
    {mode === 'signup' && <><div className="form-grid"><label>City<select required value={form.city} onChange={e => setForm({ ...form, city: e.target.value })}>{supportedCities.map(city => <option key={city}>{city}</option>)}</select></label><label>Diet<select value={form.diet} onChange={e => setForm({ ...form, diet: e.target.value as Diet })}>{diets.map(d => <option key={d}>{d}</option>)}</select></label></div><label>Delivery address <span className="label-note">Select a suggestion</span><input required value={addressLine1} onChange={e => { selectedAddressText.current = ''; setAddressLine1(e.target.value); setAddressLat(''); setAddressLng(''); }} placeholder="Ghatkopar East" />{autocompleteBusy && <span className="label-note">Finding addresses…</span>}{autocompleteError && <span className="label-note">{autocompleteError}</span>}{suggestions.length > 0 && <div className="address-suggestions" role="listbox">{suggestions.map(suggestion => <button type="button" key={suggestion.id} role="option" onMouseDown={event => event.preventDefault()} onClick={() => { selectedAddressText.current = suggestion.label; setAddressLine1(suggestion.label); setAddressLat(String(suggestion.lat)); setAddressLng(String(suggestion.lng)); setSuggestions([]); setAutocompleteError(''); }}>{suggestion.label}</button>)}</div>}</label><label>Default budget (₹)<input required type="number" min="0" value={form.budget} onChange={e => setForm({ ...form, budget: e.target.value })} /></label><label>Allergies <div className="chips">{allergenOptions.map(a => <button type="button" className={form.allergens.includes(a) ? 'chip selected' : 'chip'} key={a} onClick={() => setForm({ ...form, allergens: form.allergens.includes(a) ? form.allergens.filter(x => x !== a) : [...form.allergens, a] })}>{form.allergens.includes(a) ? '✓ ' : ''}{a}</button>)}</div></label><label>Food preferences <div className="chips">{foodPreferenceOptions.map(pref => <button type="button" className={form.foodPreferences.includes(pref) ? 'chip selected' : 'chip'} key={pref} onClick={() => setForm({ ...form, foodPreferences: form.foodPreferences.includes(pref) ? form.foodPreferences.filter(x => x !== pref) : [...form.foodPreferences, pref] })}>{form.foodPreferences.includes(pref) ? '✓ ' : ''}{pref}</button>)}</div></label></>}
    {error && <div className="error-banner">{error}</div>}<button className="button primary full" disabled={busy || (mode === 'signup' && (!addressLat || !addressLng))}>{busy ? 'One moment…' : mode === 'login' ? 'Enter Twiggy Genie →' : 'Create my profile →'}</button>
  </form><button className="text-button" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(''); }}>{mode === 'login' ? 'New here? Create an account' : 'Already have an account? Sign in'}</button></div></section></main>;
}

function ActivityStrip({ activities }: { activities: Array<{ tool: string; ok: boolean }> }) { return activities.length ? <div className="activity-strip"><span className="activity-label">LIVE</span>{activities.map((a, i) => <span className={a.ok ? 'activity success' : 'activity failure'} key={`${a.tool}-${i}`}>{a.ok ? '✓' : '!'} {a.tool.replaceAll('_', ' ')}</span>)}</div> : null; }

function PreviewCard({ preview, onConfirm, busy }: { preview: Preview; onConfirm: () => void; busy: boolean }) { return <div className="preview-card"><div className="preview-top"><div><span className="eyebrow">READY TO REVIEW</span><h3>Your order, exactly as requested</h3></div><span className="secure-pill">⌁ server verified</span></div><div className="preview-items">{preview.items.map(item => <div className="preview-line" key={item.dishId}><span><strong>{item.quantity} ×</strong> {item.name}</span><b>{money(item.lineTotal)}</b></div>)}</div><div className="preview-total"><span>Final total</span><strong>{money(preview.total)}</strong></div><p className="preview-note">Delivery to {preview.deliveryAddress.city} · ETA {preview.etaMinutes} min</p><button className="button primary full" onClick={onConfirm} disabled={busy}>{busy ? 'Placing securely…' : 'Confirm & place order'}</button><small>Nothing is placed until you confirm.</small></div>; }

type ChatMessage = { role: 'user' | 'assistant'; text: string; preview?: Preview; activities?: Array<{ tool: string; ok: boolean }> };
const welcomeMessage: ChatMessage = { role: 'assistant', text: 'Hi, I’m Twiggy. Tell me what you’re craving, or ask me to find something that fits your diet, allergens and budget.' };
function chatStorageKey(userId: string) { return `twiggy_chat_${userId}`; }
function loadChatState(userId: string): { messages: ChatMessage[]; conversationId?: string } {
  try {
    const value = JSON.parse(localStorage.getItem(chatStorageKey(userId)) || 'null') as { messages?: ChatMessage[]; conversationId?: string } | null;
    if (value?.messages?.length && value.messages.every(message => (message.role === 'user' || message.role === 'assistant') && typeof message.text === 'string')) return { messages: value.messages, conversationId: value.conversationId };
  } catch { /* start with a clean conversation if storage is unavailable */ }
  return { messages: [welcomeMessage] };
}

const chatAllergenOptions = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'];
type ChatProfileForm = { kind: 'allergens' | 'address' };

function AllergyChatForm({ initial, busy, error, onSave }: { initial: string[]; busy: boolean; error: string; onSave: (allergens: string[]) => void }) {
  const [selected, setSelected] = useState(initial);
  const toggle = (value: string) => setSelected(old => old.includes(value) ? old.filter(item => item !== value) : [...old, value]);
  return <div className="chat-profile-form"><strong>Update allergies</strong><p className="muted small-text">Select all that apply. These will be saved to your profile and used for future recommendations.</p><div className="chips">{chatAllergenOptions.map(allergen => <button type="button" className={selected.includes(allergen) ? 'chip selected' : 'chip'} key={allergen} onClick={() => toggle(allergen)}>{selected.includes(allergen) ? '✓ ' : ''}{allergen}</button>)}</div>{error && <div className="error-banner">{error}</div>}<button className="button primary small" onClick={() => onSave(selected)} disabled={busy}>{busy ? 'Saving…' : 'Save allergies'}</button></div>;
}

function AddressChatForm({ initial, busy, error, onSave }: { initial?: User['address']; busy: boolean; error: string; onSave: (address: NonNullable<User['address']>) => void }) {
  const [line1, setLine1] = useState(initial?.line1 || ''); const [city, setCity] = useState(initial?.city || 'Bengaluru');
  const [lat, setLat] = useState(initial?.lat?.toString() || ''); const [lng, setLng] = useState(initial?.lng?.toString() || '');
  const [selectedText, setSelectedText] = useState(initial?.line1 || ''); const [suggestions, setSuggestions] = useState<Array<{ id: string; label: string; city: string; lat: number; lng: number }>>([]);
  const [loading, setLoading] = useState(false); const [autocompleteError, setAutocompleteError] = useState('');
  useEffect(() => {
    const query = line1.trim();
    if (query.length < 3 || query === selectedText) { setSuggestions([]); setAutocompleteError(''); return; }
    const controller = new AbortController(); const timer = window.setTimeout(async () => {
      setLoading(true); setAutocompleteError('');
      try { const result = await api.autocompleteAddress(query, controller.signal); setSuggestions(result.suggestions); if (result.suggestions.length === 0) setAutocompleteError('No matching addresses found in India.'); }
      catch (e) { if (!controller.signal.aborted) setAutocompleteError(e instanceof Error ? e.message : 'Address suggestions are unavailable'); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    }, 350);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [line1, selectedText]);
  function select(suggestion: { label: string; city: string; lat: number; lng: number }) { setLine1(suggestion.label); setSelectedText(suggestion.label); setCity(supportedCities.find(value => value.toLowerCase() === suggestion.city.toLowerCase()) || city); setLat(String(suggestion.lat)); setLng(String(suggestion.lng)); setSuggestions([]); setAutocompleteError(''); }
  return <div className="chat-profile-form"><strong>Update delivery address</strong><p className="muted small-text">Choose a suggestion so Twiggy saves the exact address and coordinates.</p><label>Street address<input value={line1} onChange={e => { setLine1(e.target.value); setSelectedText(''); setLat(''); setLng(''); }} placeholder="Ghatkopar East" />{loading && <span className="label-note">Finding addresses…</span>}{autocompleteError && <span className="label-note">{autocompleteError}</span>}{suggestions.length > 0 && <div className="address-suggestions" role="listbox">{suggestions.map(suggestion => <button type="button" key={suggestion.id} role="option" onMouseDown={event => event.preventDefault()} onClick={() => select(suggestion)}>{suggestion.label}</button>)}</div>}</label><label>City<select value={city} onChange={e => setCity(e.target.value)}>{supportedCities.map(value => <option key={value}>{value}</option>)}</select></label>{error && <div className="error-banner">{error}</div>}<button className="button primary small" onClick={() => onSave({ label: 'Home', line1, city, lat: Number(lat), lng: Number(lng) })} disabled={busy || loading || !line1.trim() || !lat || !lng}>{busy ? 'Saving…' : 'Save address'}</button></div>;
}

function ChatView({ userId, user, onCartChange, onOrdersChange, onProfileChange }: { userId: string; user: User; onCartChange: (cart: Cart | null) => void; onOrdersChange: () => void; onProfileChange: (user: User) => void }) {
  const saved = useRef(loadChatState(userId)).current;
  const [messages, setMessages] = useState<ChatMessage[]>(saved.messages);
  const [conversationId, setConversationId] = useState<string | undefined>(saved.conversationId); const [input, setInput] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [failedMessage, setFailedMessage] = useState<string>(); const [profileForm, setProfileForm] = useState<ChatProfileForm>(); const [profileFormBusy, setProfileFormBusy] = useState(false); const [profileFormError, setProfileFormError] = useState('');
  const mounted = useRef(true); const activeRequest = useRef<AbortController | undefined>(undefined); const threadRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => { mounted.current = false; activeRequest.current?.abort(); }, []);
  useEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    thread.scrollTo({ top: thread.scrollHeight, behavior: 'smooth' });
  }, [messages, busy]);
  useEffect(() => {
    try { localStorage.setItem(chatStorageKey(userId), JSON.stringify({ messages: messages.slice(-100), conversationId })); } catch { /* chat remains usable without persistence */ }
  }, [userId, messages, conversationId]);
  async function send(text = input, recordUser = true) {
    if (!text.trim() || busy || activeRequest.current) return;
    setInput(''); setError(''); setFailedMessage(undefined); if (recordUser) setMessages(old => [...old, { role: 'user', text }]);
    if (recordUser && /\b(?:change|update|set|save|edit)\b.*\b(?:allerg(?:y|ies|en)s?|delivery\s+address|address)\b/i.test(text)) {
      const kind = /\baddress\b/i.test(text) ? 'address' : 'allergens';
      setProfileForm({ kind }); setProfileFormError('');
      setMessages(old => [...old, { role: 'assistant', text: kind === 'address' ? 'I’ve opened your saved delivery address. Choose a suggestion and save it here.' : 'I’ve opened your saved allergies. Select or remove anything that applies, then save.' }]);
      return;
    }
    const controller = new AbortController(); activeRequest.current = controller;
    const response = await runChatRequest(signal => api.chat(text, conversationId, signal), { isMounted: () => mounted.current, setBusy, setError }, controller);
    if (activeRequest.current === controller) activeRequest.current = undefined;
    if (!mounted.current || !response) { if (mounted.current) setFailedMessage(text); return; }
    setConversationId(response.conversationId); if (response.user) { onProfileChange(response.user); void api.me().then(result => onProfileChange(result.user)).catch(() => { /* the chat response is already the persisted update */ }); } const previewResult = response.toolResults.find((r: ToolResult) => r.tool === 'preview_order' && r.ok && r.data?.confirmationId); setMessages(old => [...old, { role: 'assistant', text: response.reply, preview: previewResult?.data, activities: response.activities }]); const cartResult = response.toolResults.find(r => r.tool === 'add_to_cart' || r.tool === 'view_cart'); if (cartResult?.data?.cart !== undefined) onCartChange(cartResult.data.cart); if (response.activities.some(a => a.tool === 'place_order' && a.ok)) onOrdersChange();
    if (mounted.current) setFailedMessage(undefined);
  }
  async function saveProfileForm(payload: Partial<User> & { address?: NonNullable<User['address']> }) {
    setProfileFormBusy(true); setProfileFormError('');
    try { const result = await api.updateProfile(payload); onProfileChange(result.user); setProfileForm(undefined); setMessages(old => [...old, { role: 'assistant', text: 'Saved successfully. I’ll use the updated profile for future recommendations.' }]); }
    catch (e) { setProfileFormError(e instanceof Error ? e.message : 'Could not save this profile update'); }
    finally { setProfileFormBusy(false); }
  }
  async function startNewConversation() {
    const previousConversationId = conversationId;
    setMessages([]);
    setConversationId(undefined);
    setInput('');
    setError('');
    setFailedMessage(undefined);
    setProfileForm(undefined);
    setProfileFormError('');
    if (previousConversationId) {
      try { await api.resetConversation(previousConversationId); } catch { /* a new conversation ID still isolates the next turn */ }
    }
  }
  async function confirm(preview: Preview) { await send('Yes, please place this order.'); void preview; }
  return <div className="chat-layout"><div className="chat-main"><div className="chat-intro"><div className="chat-intro-heading"><div><span className="eyebrow">YOUR FOOD COMPANION</span><h2>What are we in the mood for?</h2></div><button className="button outline" type="button" onClick={() => void startNewConversation()} disabled={busy} aria-label="Start a new conversation">＋ New conversation</button></div><p>Ask naturally. I’ll handle the search, constraints and the details.</p><div className="suggestions">{['Something spicy under ₹300', 'Jain-friendly dinner without peanuts', 'Show my cart'].map(s => <button key={s} onClick={() => void send(s)}>{s} <span>↗</span></button>)}</div></div><div className="chat-thread" ref={threadRef} aria-label="Chat messages">{messages.map((m, i) => <div className={`message-row ${m.role}`} key={i}><div className="avatar">{m.role === 'assistant' ? '✦' : 'Y'}</div><div className="message-bubble">{m.activities && <ActivityStrip activities={m.activities} />}<p>{m.text}</p>{m.preview && <PreviewCard preview={m.preview} onConfirm={() => void confirm(m.preview!)} busy={busy} />}</div></div>)}{profileForm && <div className="message-row assistant"><div className="avatar">✦</div><div className="message-bubble">{profileForm.kind === 'allergens' ? <AllergyChatForm initial={user.allergens} busy={profileFormBusy} error={profileFormError} onSave={allergens => void saveProfileForm({ allergens })} /> : <AddressChatForm initial={user.address} busy={profileFormBusy} error={profileFormError} onSave={address => void saveProfileForm({ address })} />}</div></div>}{busy && <div className="message-row assistant"><div className="avatar">✦</div><div className="typing"><i /><i /><i /></div></div>}</div>{error && <div className="error-banner">{error}{failedMessage && <button className="text-button" onClick={() => void send(failedMessage, false)}>Retry</button>}</div>}<form className="chat-composer" onSubmit={e => { e.preventDefault(); void send(); }}><input value={input} onChange={e => setInput(e.target.value)} placeholder="Tell Twiggy what you feel like eating…" aria-label="Message Twiggy" /><button className="send-button" disabled={busy || !input.trim()} aria-label="Send message">↑</button></form><p className="composer-note">Twiggy checks every dish against your profile before it reaches your cart.</p></div><aside className="chat-aside"><div className="aside-card genie-card"><div className="genie-spark">✦</div><h3>Smart by design</h3><p>Diet-aware, allergen-conscious and always transparent about your total.</p><div className="mini-rule" /><span className="status-dot" /> <small>Backend guardrails active</small></div><div className="aside-card"><span className="eyebrow">QUICK START</span><h3>Try saying…</h3><button className="quick-link" onClick={() => void send('Find vegetarian restaurants near me within my budget')}>Find vegetarian restaurants <span>→</span></button><button className="quick-link" onClick={() => void send('Add two dishes to my cart')}>Add two dishes <span>→</span></button><button className="quick-link" onClick={() => void send('Preview my order')}>Preview my order <span>→</span></button></div></aside></div>;
}

function ExploreView({ onCartChange }: { onCartChange: (cart: Cart | null) => void }) {
  const [results, setResults] = useState<SearchResult[]>([]); const [query, setQuery] = useState({ cuisine: '', max_eta: '', max_price: '' }); const [selected, setSelected] = useState<{ restaurant: Restaurant; dishes: Dish[] }>(); const [loading, setLoading] = useState(false); const [notice, setNotice] = useState('');
  async function search() { setLoading(true); setNotice(''); try { const params = new URLSearchParams({ open_only: 'true' }); if (query.cuisine) params.set('cuisine', query.cuisine); if (query.max_eta) params.set('max_eta', query.max_eta); if (query.max_price) params.set('budget', query.max_price); setResults((await api.search(params.toString())).restaurants); } catch (e) { setNotice(e instanceof Error ? e.message : 'Search failed'); } finally { setLoading(false); } }
  useEffect(() => { void search(); }, []);
  async function openMenu(id: string) { try { setSelected(await api.menu(id)); } catch (e) { setNotice(e instanceof Error ? e.message : 'Menu unavailable'); } }
  async function add(dish: Dish) { try { const result = await api.add(dish.id, 1); onCartChange(result.cart); setNotice(`${dish.name} added to your cart`); } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not add that dish'); } }
  return <div className="explore-view"><div className="section-heading"><div><span className="eyebrow">DISCOVER</span><h2>Find your next favourite</h2><p className="muted">Curated by your profile, ranked by rating and ETA.</p></div><button className="button outline" onClick={() => void search()}>↻ Refresh</button></div><div className="filter-bar"><input placeholder="Cuisine e.g. South Indian" value={query.cuisine} onChange={e => setQuery({ ...query, cuisine: e.target.value })} /><input type="number" placeholder="Max budget ₹" value={query.max_price} onChange={e => setQuery({ ...query, max_price: e.target.value })} /><input type="number" placeholder="Max ETA min" value={query.max_eta} onChange={e => setQuery({ ...query, max_eta: e.target.value })} /><button className="button dark" onClick={() => void search()}>Search</button></div>{notice && <div className="notice">{notice}</div>}{loading ? <div className="loading-grid">{[1, 2, 3].map(i => <div className="skeleton" key={i} />)}</div> : <div className="restaurant-grid">{results.map(result => <article className="restaurant-card" key={result.restaurant.id} onClick={() => void openMenu(result.restaurant.id)}><div className="restaurant-image"><span>{result.restaurant.cuisine.slice(0, 1)}</span><label>{result.restaurant.is_open ? 'OPEN' : 'CLOSED'}</label></div><div className="card-body"><div className="card-title"><h3>{result.restaurant.name}</h3><span className="rating">★ {result.restaurant.rating.toFixed(1)}</span></div><p>{result.restaurant.cuisine} · {result.restaurant.city}</p><div className="card-meta"><span>⌁ {result.eta.etaMinutes ?? '—'} min</span><span>{'₹'.repeat(result.restaurant.price_band)}</span><button onClick={e => { e.stopPropagation(); void openMenu(result.restaurant.id); }}>View menu →</button></div></div></article>)}</div>}{selected && <div className="modal-backdrop" onClick={() => setSelected(undefined)}><div className="menu-modal" onClick={e => e.stopPropagation()}><button className="modal-close" onClick={() => setSelected(undefined)}>×</button><span className="eyebrow">{selected.restaurant.cuisine.toUpperCase()}</span><h2>{selected.restaurant.name}</h2><p className="muted">{selected.restaurant.description}</p><div className="dish-list">{selected.dishes.map(dish => <div className="dish-row" key={dish.id}><div><h3>{dish.name}</h3><span>{dish.veg_type} · spice {dish.spice_level}/5 {dish.jain_friendly ? '· Jain-friendly' : ''}</span>{dish.allergens.length > 0 && <small>Contains: {dish.allergens.join(', ')}</small>}</div><div className="dish-action"><strong>{money(dish.price)}</strong><button className="button small" onClick={() => void add(dish)}>Add</button></div></div>)}</div></div></div>}</div>;
}

function CartView({ cart, onCartChange, onOrdersChange }: { cart: Cart | null; onCartChange: (cart: Cart | null) => void; onOrdersChange: () => void }) {
  const [preview, setPreview] = useState<Preview>(); const [busy, setBusy] = useState(false); const [notice, setNotice] = useState('');
  async function refresh() { try { onCartChange((await api.cart()).cart); } catch (e) { setNotice(e instanceof Error ? e.message : 'Cart unavailable'); } }
  async function quantity(id: string, value: number) { try { onCartChange((await api.update(id, value)).cart); } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not update quantity'); } }
  async function remove(id: string) { try { onCartChange((await api.remove(id)).cart); } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not remove item'); } }
  async function makePreview() { setBusy(true); setNotice(''); try { setPreview(await api.preview()); } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not preview order'); } finally { setBusy(false); } }
  async function place() { if (!preview) return; setBusy(true); try { await api.place(preview.confirmationId); setPreview(undefined); onOrdersChange(); await refresh(); setNotice('Order placed successfully.'); } catch (e) { setNotice(e instanceof Error ? e.message : 'Order could not be placed'); } finally { setBusy(false); } }
  return <div className="cart-view"><div className="section-heading"><div><span className="eyebrow">YOUR BAG</span><h2>Cart & checkout</h2></div><button className="button outline" onClick={() => void refresh()}>↻ Refresh</button></div>{notice && <div className="notice">{notice}</div>}{!cart || cart.items.length === 0 ? <div className="empty-state"><div className="empty-icon">⌁</div><h3>Your cart is waiting</h3><p>Add something delicious from Explore or ask Twiggy to find it for you.</p></div> : <div className="cart-layout"><div className="cart-panel"><div className="cart-restaurant"><div className="restaurant-badge">{cart.restaurant.cuisine.slice(0, 1)}</div><div><strong>{cart.restaurant.name}</strong><small>{cart.restaurant.city} · {cart.items.length} item{cart.items.length > 1 ? 's' : ''}</small></div></div>{cart.items.map(item => <div className="cart-line" key={item.dishId}><div><strong>{item.name}</strong><small>{money(item.unitPrice)} each</small></div><div className="quantity"><button onClick={() => item.quantity > 1 ? void quantity(item.dishId, item.quantity - 1) : void remove(item.dishId)} aria-label="Decrease quantity">−</button><span>{item.quantity}</span><button onClick={() => void quantity(item.dishId, item.quantity + 1)} aria-label="Increase quantity">+</button></div><strong>{money(item.lineTotal)}</strong></div>)}</div><aside className="checkout-panel"><span className="eyebrow">ORDER SUMMARY</span><div className="summary-row"><span>Subtotal</span><strong>{money(cart.subtotal)}</strong></div><div className="summary-row"><span>Delivery</span><strong>{money(0)}</strong></div><div className="summary-total"><span>Total</span><strong>{money(cart.subtotal)}</strong></div><p className="muted small-text">Final totals are recalculated by Twiggy’s secure backend.</p><button className="button primary full" onClick={() => void makePreview()} disabled={busy}>{busy ? 'Checking cart…' : 'Preview order →'}</button>{preview && <div className="checkout-preview"><PreviewCard preview={preview} onConfirm={() => void place()} busy={busy} /></div>}</aside></div>}</div>;
}

function OrdersView({ orders, onRefresh }: { orders: Order[]; onRefresh: () => void }) { const [notice, setNotice] = useState(''); async function action(id: string, type: 'cancel' | 'simulate') { try { if (type === 'cancel') await api.cancel(id); else await api.simulate(id); onRefresh(); } catch (e) { setNotice(e instanceof Error ? e.message : 'That order could not be updated'); } } return <div className="orders-view"><div className="section-heading"><div><span className="eyebrow">YOUR JOURNEY</span><h2>Orders</h2><p className="muted">Everything you’ve asked Twiggy to take care of.</p></div><button className="button outline" onClick={onRefresh}>↻ Refresh</button></div>{notice && <div className="notice">{notice}</div>}{orders.length === 0 ? <div className="empty-state"><div className="empty-icon">◷</div><h3>No orders yet</h3><p>Your first delicious decision is just a conversation away.</p></div> : <div className="orders-list">{orders.map(order => <article className="order-card" key={order.orderId}><div className="order-head"><div><span className="order-number">#{order.orderId.slice(-8)}</span><h3>{order.restaurantSnapshot.name}</h3><p>{order.items.map(i => `${i.quantity} × ${i.name}`).join(' · ')}</p></div><div className="order-status"><span className={`status-badge ${order.status.toLowerCase()}`}>{order.status.replaceAll('_', ' ')}</span><strong>{money(order.total)}</strong></div></div><div className="progress"><span className={['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'].indexOf(order.status) >= 0 ? 'on' : ''}>Placed</span><i /><span className={['PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.status) ? 'on' : ''}>Preparing</span><i /><span className={['OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.status) ? 'on' : ''}>On the way</span><i /><span className={order.status === 'DELIVERED' ? 'on' : ''}>Delivered</span></div><div className="order-actions"><button className="button outline small" onClick={() => void action(order.orderId, 'simulate')} disabled={['DELIVERED', 'CANCELLED'].includes(order.status)}>Advance status</button><button className="text-button danger" onClick={() => void action(order.orderId, 'cancel')} disabled={!['PLACED', 'ACCEPTED'].includes(order.status)}>Cancel order</button></div></article>)}</div>}</div>; }

function ProfileView({ user, onUpdate }: { user: User; onUpdate: (u: User) => void }) {
  const [form, setForm] = useState({ name: user.name || '', city: user.city, diet: user.diet, budget: String(user.defaultBudget), allergens: user.allergens, foodPreferences: user.foodPreferences || [], addressLine1: user.address?.line1 || '', addressCity: user.address?.city || user.city, lat: user.address?.lat?.toString() || '', lng: user.address?.lng?.toString() || '' });
  const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false); const [autocompleteBusy, setAutocompleteBusy] = useState(false); const [suggestions, setSuggestions] = useState<Array<{ id: string; label: string; line1: string; city: string; lat: number; lng: number }>>([]); const [autocompleteError, setAutocompleteError] = useState(''); const [selectedAddressText, setSelectedAddressText] = useState(user.address?.line1 || '');
  useEffect(() => {
    let active = true;
    void api.me().then(({ user: freshUser }) => {
      if (!active) return;
      onUpdate(freshUser);
      setForm({ name: freshUser.name || '', city: freshUser.city, diet: freshUser.diet, budget: String(freshUser.defaultBudget), allergens: freshUser.allergens, foodPreferences: freshUser.foodPreferences || [], addressLine1: freshUser.address?.line1 || '', addressCity: freshUser.address?.city || freshUser.city, lat: freshUser.address?.lat?.toString() || '', lng: freshUser.address?.lng?.toString() || '' });
    }).catch(() => { /* keep the current profile state if refresh is unavailable */ });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    const query = form.addressLine1.trim();
    if (query.length < 3 || query === selectedAddressText) {
      setSuggestions([]);
      setAutocompleteError('');
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => { void autocompleteCurrentAddress(query, controller.signal); }, 350);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [form.addressLine1, selectedAddressText]);
  async function save() {
    setBusy(true); setNotice('');
    try {
      const budget = Number(form.budget);
      if (!Number.isFinite(budget) || budget < 0) {
        setNotice('Enter a valid non-negative default budget.');
        return;
      }
      const result = await api.updateProfile({
        ...(form.name.trim() ? { name: form.name.trim() } : {}),
        city: form.city,
        diet: form.diet,
        budget,
        allergens: form.allergens,
        foodPreferences: form.foodPreferences,
        address: {
          city: form.addressCity,
          label: 'Home',
          ...(form.addressLine1 ? { line1: form.addressLine1 } : {}),
          ...(form.lat && form.lng ? { lat: Number(form.lat), lng: Number(form.lng) } : {}),
        },
      });
      onUpdate(result.user); setNotice('Profile saved. Twiggy will use these preferences next time.');
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not save profile'); } finally { setBusy(false); }
  }
  async function autocompleteCurrentAddress(text: string, signal?: AbortSignal) {
    const query = text.trim();
    setSuggestions([]); setAutocompleteError('');
    if (query.length < 3) return;
    setAutocompleteBusy(true);
    try {
      const result = await api.autocompleteAddress(query, signal);
      setSuggestions(result.suggestions);
      if (result.suggestions.length === 0) setAutocompleteError('No matching addresses found in India.');
    } catch (e) {
      if (signal?.aborted) return;
      setAutocompleteError(e instanceof Error ? e.message : 'Address suggestions are unavailable');
    } finally { setAutocompleteBusy(false); }
  }
  function selectAddressSuggestion(suggestion: { label: string; line1: string; city: string; lat: number; lng: number }) {
    const supportedCity = supportedCities.find(city => city.toLowerCase() === suggestion.city.toLowerCase());
    const selectedText = suggestion.label || suggestion.line1;
    setSelectedAddressText(selectedText);
    setForm(old => ({ ...old, addressLine1: selectedText, ...(supportedCity ? { addressCity: supportedCity } : {}), lat: String(suggestion.lat), lng: String(suggestion.lng) }));
    setSuggestions([]); setAutocompleteError(''); setNotice('Address selected. Save preferences to persist it.');
  }
  const toggle = (key: 'allergens' | 'foodPreferences', value: string) => setForm(old => ({ ...old, [key]: old[key].includes(value) ? old[key].filter(item => item !== value) : [...old[key], value] }));
  return <div className="profile-view"><div className="section-heading"><div><span className="eyebrow">YOUR PREFERENCES</span><h2>Profile</h2><p className="muted">Twiggy applies these settings to real catalog and cart checks.</p></div></div>{notice && <div className="notice">{notice}</div>}<div className="profile-grid"><div className="profile-card"><div className="profile-avatar">{initials(user)}</div><h3>{user.name || 'Food explorer'}</h3><p>{user.email}</p><div className="profile-stat"><span>Current diet</span><strong>{user.diet}</strong></div><div className="profile-stat"><span>Default budget</span><strong>{money(user.defaultBudget)}</strong></div></div><div className="profile-form card"><div className="form-grid"><label>Name<input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></label><label>City<select value={form.city} onChange={e => setForm({ ...form, city: e.target.value })}>{supportedCities.map(city => <option key={city}>{city}</option>)}</select></label></div><div className="form-grid"><label>Diet<select value={form.diet} onChange={e => setForm({ ...form, diet: e.target.value as Diet })}>{diets.map(d => <option key={d}>{d}</option>)}</select></label><label>Budget (₹)<input type="number" min="0" value={form.budget} onChange={e => setForm({ ...form, budget: e.target.value })} /></label></div><label>Allergies <span className="label-note">Select all that apply</span><div className="chips">{allergenOptions.map(a => <button type="button" className={form.allergens.includes(a) ? 'chip selected' : 'chip'} key={a} onClick={() => toggle('allergens', a)}>{form.allergens.includes(a) ? '✓ ' : ''}{a}</button>)}</div></label><label>Food preferences <span className="label-note">Default cuisines; an explicit request can override them</span><div className="chips">{foodPreferenceOptions.map(pref => <button type="button" className={form.foodPreferences.includes(pref) ? 'chip selected' : 'chip'} key={pref} onClick={() => toggle('foodPreferences', pref)}>{form.foodPreferences.includes(pref) ? '✓ ' : ''}{pref}</button>)}</div></label><div className="divider" /><span className="eyebrow">DELIVERY ADDRESS</span><label>Street address<input value={form.addressLine1} onChange={e => { setSelectedAddressText(''); setForm({ ...form, addressLine1: e.target.value, lat: '', lng: '' }); }} placeholder="Ghatkopar" aria-label="Delivery address" />{autocompleteBusy && <span className="label-note">Finding addresses…</span>}{autocompleteError && <span className="label-note">{autocompleteError}</span>}{suggestions.length > 0 && <div className="address-suggestions" role="listbox">{suggestions.map(suggestion => <button type="button" key={suggestion.id} role="option" onMouseDown={event => event.preventDefault()} onClick={() => selectAddressSuggestion(suggestion)}>{suggestion.label}</button>)}</div>}</label><div className="form-grid"><label>Address city<select value={form.addressCity} onChange={e => { setSelectedAddressText(''); setForm({ ...form, addressCity: e.target.value, lat: '', lng: '' }); }}>{supportedCities.map(city => <option key={city}>{city}</option>)}</select></label><label>Latitude<input type="number" value={form.lat} readOnly placeholder="Select an address suggestion" /></label></div><label>Longitude<input type="number" value={form.lng} readOnly placeholder="Select an address suggestion" /></label><button className="button primary" onClick={() => void save()} disabled={busy || autocompleteBusy || !form.lat || !form.lng}>{busy ? 'Saving…' : 'Save preferences'}</button></div></div></div>;
}

function App() { const [user, setUser] = useState<User | null>(null); const [tab, setTab] = useState<'chat' | 'explore' | 'cart' | 'orders' | 'profile'>('chat'); const [cart, setCart] = useState<Cart | null>(null); const [orders, setOrders] = useState<Order[]>([]); const [booting, setBooting] = useState(true); const [error, setError] = useState(''); async function refreshCart() { try { setCart((await api.cart()).cart); } catch { /* session errors are handled by the visible auth boundary */ } } async function refreshOrders() { try { setOrders((await api.orders()).orders); } catch { /* keep existing view */ } } useEffect(() => { if (!api.token) { setBooting(false); return; } Promise.all([api.me(), api.cart(), api.orders()]).then(([me, cartResult, orderResult]) => { setUser(me.user); setCart(cartResult.cart); setOrders(orderResult.orders); }).catch(e => { api.logout(); setError(e instanceof Error ? e.message : 'Session expired'); }).finally(() => setBooting(false)); }, []); if (booting) return <div className="boot"><span className="brand-mark">✦</span><div className="typing"><i /><i /><i /></div></div>; if (!user) return <><AuthScreen onAuth={u => { setUser(u); void refreshCart(); void refreshOrders(); }} />{error && <div className="toast">{error}</div>}</>; return <div className="app-shell"><header className="topbar"><button className="mobile-menu" onClick={() => setTab(tab === 'chat' ? 'explore' : 'chat')}>☰</button><button className="brand brand-button" onClick={() => setTab('chat')}><span className="brand-mark">✦</span> Twiggy <em>Genie</em></button><nav><button className={tab === 'chat' ? 'active' : ''} onClick={() => setTab('chat')}>Genie</button><button className={tab === 'explore' ? 'active' : ''} onClick={() => setTab('explore')}>Explore</button><button className={tab === 'cart' ? 'active' : ''} onClick={() => setTab('cart')}>Cart {cart?.items.length ? <b>{cart.items.length}</b> : null}</button><button className={tab === 'orders' ? 'active' : ''} onClick={() => { setTab('orders'); void refreshOrders(); }}>Orders</button></nav><div className="user-menu"><button className="user-avatar" onClick={() => setTab('profile')}>{initials(user)}</button><span>{user.name || 'You'}</span><button className="logout" onClick={() => { api.logout(); setUser(null); }}>↪</button></div></header><main className={`content ${tab === 'chat' ? 'content-chat' : ''}`}>{tab === 'chat' && <div hidden={tab !== 'chat'}><ChatView userId={user.id} user={user} onCartChange={c => setCart(c)} onOrdersChange={() => void refreshOrders()} onProfileChange={updatedUser => setUser(updatedUser)} /></div>}{tab === 'explore' && <ExploreView onCartChange={c => setCart(c)} />}{tab === 'cart' && <CartView cart={cart} onCartChange={c => setCart(c)} onOrdersChange={() => { void refreshOrders(); void refreshCart(); }} />}{tab === 'orders' && <OrdersView orders={orders} onRefresh={() => void refreshOrders()} />}{tab === 'profile' && <ProfileView user={user} onUpdate={u => { setUser(u); }} />}</main></div>; }

// React's strict mode is intentionally omitted here: the API state is user-scoped and
// the explicit call sites above make every network action visible and auditable.
import { createRoot } from 'react-dom/client';
createRoot(document.getElementById('root')!).render(<App />);
