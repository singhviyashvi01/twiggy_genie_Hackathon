import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { api, Cart, Diet, Dish, foodPreferenceOptions, GroupOrder, MysteryResult, Order, Preview, Restaurant, SearchResult, supportedCities, ToolResult, User } from './api';
import { runChatRequest } from './chatRequest';
import { selectMealDishes } from './mealPlanner';
import Lenis from 'lenis';
import 'lenis/dist/lenis.css';
import '@google/model-viewer';
import Loader from './Loader';
import './styles.css';

const diets: Diet[] = ['veg', 'jain', 'eggetarian', 'nonveg'];
const allergenOptions = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'];

function money(value: number) { return `₹${value.toLocaleString('en-IN')}`; }
function initials(user?: User | null) { return (user?.name || user?.email || 'T').slice(0, 1).toUpperCase(); }

type SpeechRecognitionResultLike = { isFinal: boolean; [index: number]: { transcript: string } };
type SpeechRecognitionEventLike = { resultIndex: number; results: { length: number; [index: number]: SpeechRecognitionResultLike } };
type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
};
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function speechRecognitionConstructor(): SpeechRecognitionConstructor | undefined {
  if (typeof window === 'undefined') return undefined;
  const browserWindow = window as Window & { webkitSpeechRecognition?: SpeechRecognitionConstructor; SpeechRecognition?: SpeechRecognitionConstructor };
  return browserWindow.SpeechRecognition || browserWindow.webkitSpeechRecognition;
}

function VisualDishCard({ dish, cuisine, onAdd, onAsk, busy = false, added = false, chatVisual = false }: { dish: Dish; cuisine: string; onAdd?: () => void; onAsk?: () => void; busy?: boolean; added?: boolean; chatVisual?: boolean }) {
  return <article className="visual-dish-card">
    {chatVisual ? <div className="visual-dish-banner"><div className="visual-dish-icon" aria-hidden="true">✦</div><div><span className="visual-dish-category">{cuisine}</span><small>Verified menu item</small></div><span className="dish-veg-badge"><i className={dish.veg_type === 'veg' ? 'veg' : dish.veg_type === 'egg' ? 'egg' : 'nonveg'} />{dish.veg_type === 'nonveg' ? 'Non-veg' : dish.veg_type === 'egg' ? 'Egg' : 'Veg'}</span></div> : <div className="visual-dish-image"><span aria-hidden="true">✦</span><span className="dish-veg-badge"><i className={dish.veg_type === 'veg' ? 'veg' : dish.veg_type === 'egg' ? 'egg' : 'nonveg'} />{dish.veg_type === 'nonveg' ? 'Non-veg' : dish.veg_type === 'egg' ? 'Egg' : 'Veg'}</span></div>}
    <div className="visual-dish-body"><div className="visual-dish-heading"><h3>{dish.name}</h3><strong>{money(dish.price)}</strong></div><div className="visual-dish-meta"><span>★ {dish.rating.toFixed(1)}</span><span>🌶 {dish.spice_level}/5</span>{chatVisual && <span>⌁ {dish.prep_minutes} min</span>}</div>{chatVisual && <p className="visual-dish-description">{cuisine} menu · {dish.jain_friendly ? 'Jain-friendly preparation recorded' : 'Dietary details shown from the menu record'}</p>}<div className="visual-dish-tags">{dish.jain_friendly && <span>Jain-friendly</span>}{dish.allergens.length > 0 ? <span>Contains {dish.allergens.join(', ')}</span> : <span>No recorded allergens</span>}</div><div className="visual-dish-actions">{onAsk && <button className="text-button" type="button" onClick={onAsk}>Ask Twiggy</button>}{onAdd && <button className="button primary small" type="button" disabled={busy} onClick={onAdd}>{busy ? 'Adding…' : added ? 'Added ✓' : 'Add to cart'}</button>}</div></div>
  </article>;
}

function VisualDishGrid({ dishes, cuisine, onAdd, onAsk, busyDishId, addedDishId, chatVisual = false }: { dishes: Dish[]; cuisine: string; onAdd?: (dish: Dish) => void; onAsk?: (dish: Dish) => void; busyDishId?: string; addedDishId?: string; chatVisual?: boolean }) {
  return <div className="visual-dish-grid">{dishes.map(dish => <VisualDishCard key={dish.id} dish={dish} cuisine={cuisine} chatVisual={chatVisual} added={addedDishId === dish.id} onAdd={onAdd ? () => onAdd(dish) : undefined} onAsk={onAsk ? () => onAsk(dish) : undefined} busy={busyDishId === dish.id} />)}</div>;
}

function speakText(text: string) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'en-IN';
  utterance.rate = 0.98;
  utterance.pitch = 1.02;
  window.speechSynthesis.speak(utterance);
}

// Short, local Web Audio cues keep the wheel self-contained and require no external assets.
function playAudioNotes(notes: number[], stepMs: number, durationMs: number) {
  if (typeof window === 'undefined' || !('AudioContext' in window)) return;
  const context = new window.AudioContext();
  void context.resume();
  notes.forEach((frequency, index) => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const start = context.currentTime + (index * stepMs) / 1000;
    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.08, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + durationMs / 1000);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + durationMs / 1000 + 0.02);
  });
  window.setTimeout(() => { void context.close(); }, notes.length * stepMs + durationMs + 100);
}

function playShuffleSound() { playAudioNotes([180, 230], 38, 75); }
function playMagicSound() { playAudioNotes([523, 659, 784, 1047], 105, 210); }

function LandingPage({ onStart }: { onStart: (mode: 'login' | 'signup') => void }) {
  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let lenis: Lenis | null = null;
    let frame = 0;

    const stop = () => {
      window.cancelAnimationFrame(frame);
      lenis?.destroy();
      lenis = null;
    };

    const tick = (time: number) => {
      if (!lenis) return;
      lenis.raf(time);
      frame = window.requestAnimationFrame(tick);
    };

    const start = () => {
      stop();
      if (reducedMotion.matches) return;
      lenis = new Lenis({
        lerp: 0.06,
        smoothWheel: true,
        syncTouch: false,
        wheelMultiplier: 1,
        anchors: true,
      });
      frame = window.requestAnimationFrame(tick);
    };

    start();
    reducedMotion.addEventListener('change', start);
    return () => {
      reducedMotion.removeEventListener('change', start);
      stop();
    };
  }, []);

  useEffect(() => {
    const stage = document.querySelector('.landing-hero-art');
    if (!stage) return;
    const viewer = document.createElement('model-viewer');
    viewer.className = 'landing-model';
    viewer.setAttribute('src', '/models/twiggy-yellow-rice.glb');
    viewer.setAttribute('alt', 'A bowl of yellow rice rotating in the Twiggy Genie hero');
    viewer.setAttribute('camera-controls', '');
    viewer.setAttribute('disable-zoom', '');
    viewer.setAttribute('auto-rotate', '');
    viewer.setAttribute('auto-rotate-delay', '0');
    viewer.setAttribute('rotation-per-second', '20deg');
    viewer.setAttribute('interaction-prompt', 'none');
    viewer.setAttribute('shadow-intensity', '1');
    stage.appendChild(viewer);
    return () => viewer.remove();
  }, []);

  return <main className="landing-page"><div className="landing-glow landing-glow-one" /><div className="landing-glow landing-glow-two" /><header className="landing-nav"><button className="landing-brand" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}><span>✦</span> Twiggy <em>Genie</em></button><nav><a href="#how-it-works">How it works</a><a href="#perfect-meal">Perfect meal</a><a href="#safe-checkout">Safe checkout</a></nav><div className="landing-auth"><button className="landing-ghost" onClick={() => onStart('login')}>Log in</button><button className="landing-primary small" onClick={() => onStart('signup')}>Get started</button></div></header><section className="landing-hero"><div className="landing-hero-copy"><span className="landing-eyebrow">YOUR PERSONAL FOOD COMPANION · INDIA</span><h1>FIND YOUR<br /><i>PERFECT</i><br />BITE.</h1><p>Tell Twiggy what you’re craving. She finds real food that fits your taste, your profile and your moment.</p><div className="landing-hero-actions"><button className="landing-primary" onClick={() => onStart('signup')}>Start with Twiggy <span>↗</span></button><button className="landing-text-link" onClick={() => onStart('login')}>I already have an account →</button></div><div className="landing-proof"><span><b>✦</b> Profile-aware</span><span><b>◌</b> Real menus</span><span><b>⌁</b> Safe checkout</span></div></div><div className="landing-hero-art" aria-hidden="true"><div className="landing-orbit orbit-one" /><div className="landing-orbit orbit-two" /><div className="landing-bowl"><span className="bowl-steam steam-one" /><span className="bowl-steam steam-two" /><span className="bowl-food">✦</span><span className="bowl-leaf leaf-one">⌁</span><span className="bowl-leaf leaf-two">⌁</span></div><span className="landing-stamp">EAT<br /><em>CURIOUS</em></span><span className="landing-side-note">GOOD FOOD<br />NO GUESSWORK</span></div></section><div className="landing-divider"><span>✦</span><span>BUILT FOR YOUR CRAVINGS</span><span>✦</span></div><section className="landing-section" id="how-it-works"><div className="landing-section-title"><span className="landing-eyebrow">THE GENIE EFFECT</span><h2>Less scrolling.<br /><i>More savouring.</i></h2></div><div className="landing-feature-grid"><article><span className="landing-feature-number">01</span><h3>Say what you feel</h3><p>Natural language, English or Hinglish. “Something spicy under ₹300” is enough to begin.</p></article><article><span className="landing-feature-number">02</span><h3>She gets your context</h3><p>Your diet, allergies, city and budget stay in the picture without making you repeat yourself.</p></article><article><span className="landing-feature-number">03</span><h3>You stay in control</h3><p>Verified menus, server-side totals and an explicit confirmation before any order is placed.</p></article></div></section><section className="landing-meal-band" id="perfect-meal"><div><span className="landing-eyebrow">A LITTLE FOOD MAGIC</span><h2>BUILD A MEAL<br /><i>THAT FEELS LIKE YOU.</i></h2></div><div className="landing-meal-copy"><p>Take the playful quiz. Twiggy combines real dishes from open restaurants into a meal that matches your mood, hunger, spice tolerance and budget.</p><button className="landing-ghost" onClick={() => onStart('signup')}>Make it personal →</button></div></section><section className="landing-safe" id="safe-checkout"><span className="landing-eyebrow">THOUGHTFUL BY DESIGN</span><h2>YOUR CRAVING.<br /><i>YOUR RULES.</i></h2><div className="landing-safe-row"><span>Diet-aware recommendations</span><span>Allergen-conscious filtering</span><span>Transparent totals</span><span>One clear confirmation</span></div></section><footer className="landing-footer"><button className="landing-brand" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}><span>✦</span> Twiggy <em>Genie</em></button><small>Made for better food decisions.</small><button className="landing-text-link" onClick={() => onStart('signup')}>Join the table ↗</button></footer></main>;
}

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

type ChatCatalogGroup = { restaurant: Restaurant; dishes: Dish[] };
type ChatRestaurantResult = { restaurant: Restaurant; etaMinutes: number | null };
type ChatMessage = { role: 'user' | 'assistant'; text: string; preview?: Preview; activities?: Array<{ tool: string; ok: boolean }>; menu?: MysteryResult; catalog?: ChatCatalogGroup[]; restaurants?: ChatRestaurantResult[] };

function visualCatalogFromResults(results: ToolResult[]): ChatCatalogGroup[] {
  const groups: ChatCatalogGroup[] = [];
  for (const result of results) {
    if (!result.ok || !result.data || typeof result.data !== 'object') continue;
    const data = result.data as { restaurant?: Restaurant; dishes?: Dish[]; restaurants?: Array<{ restaurant?: Restaurant; dishes?: Dish[] }> };
    if (result.tool === 'get_menu' && data.restaurant && Array.isArray(data.dishes)) {
      groups.push({ restaurant: data.restaurant, dishes: data.dishes });
    }
    if (result.tool === 'search_restaurants' && Array.isArray(data.restaurants)) {
      for (const item of data.restaurants) {
        if (item.restaurant && Array.isArray(item.dishes) && item.dishes.length > 0) groups.push({ restaurant: item.restaurant, dishes: item.dishes });
      }
    }
  }
  return [...new Map(groups.map(group => [group.restaurant.id, group])).values()];
}

function visualRestaurantsFromResults(results: ToolResult[]): ChatRestaurantResult[] {
  const restaurants: ChatRestaurantResult[] = [];
  for (const result of results) {
    if (!result.ok || result.tool !== 'search_restaurants' || !result.data || typeof result.data !== 'object') continue;
    const data = result.data as { restaurants?: Array<{ restaurant?: Restaurant; eta?: { etaMinutes?: number | null } }> };
    if (!Array.isArray(data.restaurants)) continue;
    for (const item of data.restaurants) {
      if (item.restaurant) restaurants.push({ restaurant: item.restaurant, etaMinutes: item.eta?.etaMinutes ?? null });
    }
  }
  return [...new Map(restaurants.map(result => [result.restaurant.id, result])).values()];
}

function CompactDishRows({ dishes, onAdd, busyDishId }: { dishes: Dish[]; onAdd: (dish: Dish) => void; busyDishId?: string }) {
  return <div className="compact-dish-rows">{dishes.map(dish => <div className="compact-dish-row" key={dish.id}><div className="compact-dish-main"><strong>{dish.name}</strong><small>★ {dish.rating.toFixed(1)} · 🌶 {dish.spice_level}/5 · ⌁ {dish.prep_minutes} min{dish.jain_friendly ? ' · Jain-friendly' : ''}</small></div><b>{money(dish.price)}</b><button className="button primary small" type="button" disabled={busyDishId === dish.id} onClick={() => onAdd(dish)}>{busyDishId === dish.id ? 'Adding…' : 'Add'}</button></div>)}</div>;
}

function ChatCatalogCards({ groups, onAdd, onAsk: _onAsk, busyDishId }: { groups: ChatCatalogGroup[]; onAdd: (dish: Dish) => void; onAsk?: (dish: Dish) => void; busyDishId?: string }) {
  return <div className="chat-catalog-cards">{groups.map(group => <section className="chat-catalog-group" key={group.restaurant.id}><div className="chat-catalog-heading"><div><span className="eyebrow">VERIFIED MENU</span><h3>{group.restaurant.name}</h3><small>{group.restaurant.cuisine} · ★ {group.restaurant.rating.toFixed(1)}</small></div><span className="open-pill">{group.restaurant.is_open ? 'OPEN' : 'CLOSED'}</span></div><CompactDishRows dishes={group.dishes} onAdd={onAdd} busyDishId={busyDishId} /></section>)}</div>;
}

function ChatRestaurantCards({ results, onSelect }: { results: ChatRestaurantResult[]; onSelect: (restaurant: Restaurant) => void }) {
  return <div className="chat-restaurant-cards">{results.map(result => <button className="chat-restaurant-card" type="button" key={result.restaurant.id} onClick={() => onSelect(result.restaurant)}><span className="chat-restaurant-mark" aria-hidden="true">{result.restaurant.cuisine.slice(0, 1)}</span><span className="chat-restaurant-copy"><strong>{result.restaurant.name}</strong><small>{result.restaurant.cuisine} · {result.restaurant.city}</small><small>★ {result.restaurant.rating.toFixed(1)} · {result.restaurant.is_open ? 'Open now' : 'Closed'} · ETA {result.etaMinutes === null ? 'unavailable' : `${result.etaMinutes} min`}</small></span><b aria-hidden="true">→</b></button>)}</div>;
}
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

function MysteryMenuCard({ menu, onAdd, onAsk: _onAsk, busyDishId }: { menu: MysteryResult; onAdd?: (dish: Dish) => void; onAsk?: (dish: Dish) => void; busyDishId?: string }) {
  return <div className="mystery-menu-card"><div className="mystery-menu-heading"><span className="eyebrow">VERIFIED MENU · {menu.restaurant.name}</span><span className="open-pill">{menu.restaurant.is_open ? 'OPEN' : 'CLOSED'}</span></div><p className="muted small-text">{menu.restaurant.cuisine} · ★ {menu.restaurant.rating.toFixed(1)}{menu.eta.etaMinutes === null ? ' · ETA unavailable until an address is saved' : ` · ETA ${menu.eta.etaMinutes} min`}</p>{onAdd && <CompactDishRows dishes={menu.dishes} onAdd={onAdd} busyDishId={busyDishId} />}<small className="muted">Live profile-checked dishes. Choose Add when you’re ready.</small></div>;
}

function MoveSlideCard({ active }: { active: boolean }) {
  return <div className={active ? 'move-slide-card is-active' : 'move-slide-card'} aria-label="Restaurant wheel animation">
    <div className="wrap_card">
      <div className="card"><div className="content"><span>X</span><svg fill="none" viewBox="0 0 24 24" height={48} width={48} className="icon" xmlns="http://www.w3.org/2000/svg"><path fill="url(#gradient-full)" d="M12.3999 17.4999C11.8999 17.2999 11.2999 17.3999 11.0999 17.8999L9.29989 21.4999C8.99989 21.9999 9.19989 22.5999 9.69989 22.8999C9.79989 22.9999 9.99989 22.9999 10.1999 22.9999C10.5999 22.9999 10.8999 22.7999 11.0999 22.4999L12.8999 18.8999C13.0999 18.2999 12.8999 17.6999 12.3999 17.4999Z" /><path fill="url(#gradient-full)" d="M17 17.4999C16.5 17.2999 15.9 17.3999 15.7 17.8999L13.9 21.4999C13.7 21.9999 13.8 22.5999 14.3 22.7999C14.4 22.8999 14.6 22.8999 14.8 22.8999C15.2 22.8999 15.5 22.6999 15.7 22.3999L17.5 18.7999C17.7 18.2999 17.5 17.6999 17 17.4999Z" /><path fill="url(#gradient-full)" d="M7.89994 17.4999C7.39994 17.2999 6.79994 17.3999 6.59994 17.8999L4.79994 21.4999C4.59994 21.9999 4.69994 22.5999 5.19994 22.7999C5.29994 22.9999 5.49994 22.9999 5.59994 22.9999C5.99994 22.9999 6.29994 22.7999 6.49994 22.4999L8.29994 18.8999C8.59994 18.2999 8.39994 17.6999 7.89994 17.4999Z" /><path fill="url(#gradient-full)" d="M15.2 1C12.4 1 9.9 2.5 8.5 4.8C8 4.7 7.5 4.6 7 4.6C3.7 4.6 1 7.3 1 10.6C1 13.9 3.7 16.6 7 16.6H15.2C19.5 16.6 23 13.1 23 8.8C23 4.5 19.5 1 15.2 1Z" /></svg></div></div>
      <div className="card"><div className="content"><span>Y</span><svg fill="none" viewBox="0 0 24 24" height={48} width={48} className="icon" xmlns="http://www.w3.org/2000/svg"><path fill="url(#gradient-full)" d="M12.2999 22.0001C9.59992 22.0001 6.99992 21.0001 4.99992 19.0001C0.999923 15.0001 0.999923 8.70009 4.89992 4.80009C6.29992 3.30009 8.19992 2.30009 10.2999 2.00009C10.6999 1.90009 11.0999 2.10009 11.2999 2.50009C11.4999 2.90009 11.4999 3.30009 11.1999 3.60009C8.99992 6.10009 9.19992 10.0001 11.5999 12.4001C13.9999 14.8001 17.7999 15.0001 20.2999 12.8001C20.5999 12.5001 21.0999 12.5001 21.3999 12.7001C21.7999 12.9001 21.9999 13.3001 21.8999 13.7001C21.5999 15.8001 20.5999 17.6001 19.1999 19.1001C17.2999 21.0001 14.7999 22.0001 12.2999 22.0001Z" /></svg></div></div>
      <div className="card"><div className="content"><span>Z</span><svg fill="none" viewBox="0 0 24 24" height={48} width={48} className="icon" xmlns="http://www.w3.org/2000/svg"><path fill="url(#gradient-full)" d="M8.49995 22.9999C8.19995 22.9999 7.89995 22.8999 7.59995 22.7999C6.79995 22.3999 6.39995 21.5999 6.59995 20.7999L7.79995 14.9999H5.99995C5.19995 14.9999 4.49995 14.4999 4.19995 13.7999C3.89995 13.0999 3.99995 12.2999 4.59995 11.7999L14.0999 1.6999C14.6999 1.0999 15.6999 .899901 16.3999 1.2999C17.1999 1.6999 17.5999 2.4999 17.3999 3.2999L16.1999 9.0999H17.9999C18.7999 9.0999 19.4999 9.5999 19.7999 10.2999C20.0999 10.9999 19.9999 11.7999 19.3999 12.2999L9.89995 22.3999C9.49995 22.7999 8.99995 22.9999 8.49995 22.9999Z" /></svg></div></div>
      <svg className="move-slide-defs" aria-hidden="true"><defs><linearGradient id="gradient-full" x1="0%" y1="0%" x2="120%" y2="120%"><stop offset="0%" stopColor="#ffffff" /><stop offset="100%" stopColor="#ffffff00" /></linearGradient></defs></svg><div className="lines"><div className="line" /><div className="line" /></div>
    </div>
  </div>;
}

function MysteryWheel({ busy, onSpin, onClose }: { busy: boolean; onSpin: () => void; onClose: () => void }) {
  return <div className="modal-backdrop spin-wheel-backdrop" role="dialog" aria-modal="true" aria-label="Spin the Wheel"><div className="spin-wheel-modal"><button className="modal-close" onClick={onClose} disabled={busy} aria-label="Close wheel">×</button><div className="spin-wheel-copy"><span className="eyebrow">A LITTLE MAGIC</span><h2>Spin the Wheel</h2><p className="muted">One completely random pick from restaurants that fit your saved profile.</p></div><MoveSlideCard active={busy} /><button type="button" className="button dark full mystery-spin" onClick={onSpin} disabled={busy}>{busy ? 'Revealing your pick…' : 'Spin the wheel'}</button><small className="muted spin-wheel-note">Twiggy always checks your city, diet, allergies, budget and open-status rules. Nothing is added or ordered automatically.</small></div></div>;
}

function ChatView({ userId, user, onCartChange, onOrdersChange, onProfileChange }: { userId: string; user: User; onCartChange: (cart: Cart | null) => void; onOrdersChange: () => void; onProfileChange: (user: User) => void }) {
  const saved = useRef(loadChatState(userId)).current;
  const [messages, setMessages] = useState<ChatMessage[]>(saved.messages);
  const [conversationId, setConversationId] = useState<string | undefined>(saved.conversationId); const [input, setInput] = useState(''); const [busy, setBusy] = useState(false); const [addingDishId, setAddingDishId] = useState<string>(); const [error, setError] = useState(''); const [failedMessage, setFailedMessage] = useState<string>(); const [profileForm, setProfileForm] = useState<ChatProfileForm>(); const [profileFormBusy, setProfileFormBusy] = useState(false); const [profileFormError, setProfileFormError] = useState(''); const [mysteryBusy, setMysteryBusy] = useState(false); const [wheelOpen, setWheelOpen] = useState(false);
  const mounted = useRef(true); const activeRequest = useRef<AbortController | undefined>(undefined); const threadRef = useRef<HTMLDivElement>(null); const shuffleTimer = useRef<number | undefined>(undefined); const recognitionRef = useRef<SpeechRecognitionLike | undefined>(undefined); const voiceResponseRef = useRef(false);
  const [listening, setListening] = useState(false);
  useEffect(() => () => { mounted.current = false; activeRequest.current?.abort(); recognitionRef.current?.stop(); if (shuffleTimer.current !== undefined) window.clearInterval(shuffleTimer.current); if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel(); }, []);
  useEffect(() => {
    const thread = threadRef.current;
    if (!thread) return;
    thread.scrollTo({ top: thread.scrollHeight, behavior: 'smooth' });
  }, [messages, busy]);
  useEffect(() => {
    try { localStorage.setItem(chatStorageKey(userId), JSON.stringify({ messages: messages.slice(-100), conversationId })); } catch { /* chat remains usable without persistence */ }
  }, [userId, messages, conversationId]);
  useEffect(() => {
    const prefill = localStorage.getItem('twiggy_chat_prefill');
    if (prefill) { setInput(prefill); localStorage.removeItem('twiggy_chat_prefill'); }
  }, []);
  async function addDisplayedDish(dish: Dish) {
    if (addingDishId) return;
    setAddingDishId(dish.id); setError('');
    try { const result = await api.add(dish.id, 1); onCartChange(result.cart); setMessages(old => [...old, { role: 'assistant', text: 'Added to your cart. The backend rechecked your profile restrictions and current price.' }]); }
    catch (e) { setError(e instanceof Error ? e.message : 'That dish could not be added to your cart'); }
    finally { setAddingDishId(undefined); }
  }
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
    if (!mounted.current || !response) { voiceResponseRef.current = false; if (mounted.current) setFailedMessage(text); return; }
    setConversationId(response.conversationId); if (response.user) { onProfileChange(response.user); void api.me().then(result => onProfileChange(result.user)).catch(() => { /* the chat response is already the persisted update */ }); } const previewResult = response.toolResults.find((r: ToolResult) => r.tool === 'preview_order' && r.ok && r.data?.confirmationId); const catalog = visualCatalogFromResults(response.toolResults); const restaurants = visualRestaurantsFromResults(response.toolResults); const displayText = catalog.length > 0 ? 'Here are the matching dishes, grouped by restaurant.' : restaurants.length > 0 ? 'Here are the matching restaurants.' : response.reply; setMessages(old => [...old, { role: 'assistant', text: displayText, preview: previewResult?.data, activities: response.activities, ...(catalog.length > 0 ? { catalog } : {}), ...(restaurants.length > 0 ? { restaurants } : {}) }]); const cartResult = response.toolResults.find(r => r.tool === 'add_to_cart' || r.tool === 'view_cart'); if (cartResult?.data?.cart !== undefined) onCartChange(cartResult.data.cart); if (response.activities.some(a => a.tool === 'place_order' && a.ok)) onOrdersChange();
    if (voiceResponseRef.current) { speakText(response.reply); voiceResponseRef.current = false; }
    if (mounted.current) setFailedMessage(undefined);
  }
  function toggleVoiceInput() {
    if (listening) { recognitionRef.current?.stop(); setListening(false); return; }
    const Recognition = speechRecognitionConstructor();
    if (!Recognition) { setError('Voice input is not supported in this browser. Try Chrome or Safari.'); return; }
    if (busy) return;
    const recognition = new Recognition();
    recognition.lang = 'en-IN';
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.onresult = event => {
      let transcript = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) transcript += event.results[index][0].transcript;
      setInput(transcript);
      const finalResult = event.results[event.results.length - 1];
      if (finalResult?.isFinal && transcript.trim()) {
        voiceResponseRef.current = true;
        setListening(false);
        recognition.stop();
        void send(transcript.trim());
      }
    };
    recognition.onerror = event => { setListening(false); setError(event.error === 'not-allowed' ? 'Microphone access was blocked. Allow microphone access and try again.' : 'I could not hear that clearly. Please try again.'); };
    recognition.onend = () => { if (mounted.current) setListening(false); };
    recognitionRef.current = recognition;
    setError(''); setListening(true);
    try { recognition.start(); } catch { setListening(false); setError('Voice input could not start. Please try again.'); }
  }
  async function saveProfileForm(payload: Partial<User> & { address?: NonNullable<User['address']> }) {
    setProfileFormBusy(true); setProfileFormError('');
    try { const result = await api.updateProfile(payload); onProfileChange(result.user); setProfileForm(undefined); setMessages(old => [...old, { role: 'assistant', text: 'Saved successfully. I’ll use the updated profile for future recommendations.' }]); }
    catch (e) { setProfileFormError(e instanceof Error ? e.message : 'Could not save this profile update'); }
    finally { setProfileFormBusy(false); }
  }
  async function spinMystery() {
    if (mysteryBusy || busy) return;
    setMysteryBusy(true); setError('');
    playShuffleSound();
    shuffleTimer.current = window.setInterval(playShuffleSound, 190);
    try {
      const response = await api.mysteryRestaurant('random', conversationId);
      setConversationId(response.conversationId);
      await new Promise(resolve => window.setTimeout(resolve, 1200));
      if (!mounted.current) return;
      if (shuffleTimer.current !== undefined) window.clearInterval(shuffleTimer.current);
      shuffleTimer.current = undefined;
      playMagicSound();
      setMessages(old => [...old, { role: 'assistant', text: `I've picked ${response.mystery.restaurant.name} for you!`, menu: response.mystery, activities: [{ tool: 'search_restaurants', ok: true }, { tool: 'get_menu', ok: true }] }]);
      setWheelOpen(false);
    } catch (e) { if (shuffleTimer.current !== undefined) window.clearInterval(shuffleTimer.current); shuffleTimer.current = undefined; setError(e instanceof Error ? e.message : 'Mystery Restaurant is unavailable right now.'); }
    finally { setMysteryBusy(false); }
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
  return <div className="chat-layout"><div className="chat-main"><div className="chat-intro"><div className="chat-intro-heading"><div><span className="eyebrow">YOUR FOOD COMPANION</span><h2>What are we in the mood for?</h2></div><div className="chat-header-actions"><button className="button outline" type="button" onClick={() => void startNewConversation()} disabled={busy || mysteryBusy} aria-label="Start a new conversation">＋ New conversation</button><button className="button dark spin-wheel-trigger" type="button" onClick={() => setWheelOpen(true)} disabled={busy || mysteryBusy} aria-label="Spin the Wheel">✦ Spin the Wheel</button></div></div><p>Ask naturally. I’ll handle the search, constraints and the details.</p><div className="suggestions">{['Something spicy under ₹300', 'Jain-friendly dinner without peanuts', 'Show my cart'].map(s => <button key={s} onClick={() => void send(s)}>{s} <span>↗</span></button>)}</div></div><div className="chat-thread" ref={threadRef} aria-label="Chat messages">{messages.map((m, i) => <div className={`message-row ${m.role}`} key={i}><div className="avatar">{m.role === 'assistant' ? '✦' : 'Y'}</div><div className="message-bubble">{m.activities && <ActivityStrip activities={m.activities} />}{m.role === 'assistant' && <button className="speaker-button" type="button" onClick={() => speakText(m.text)} aria-label="Read Twiggy's message aloud">🔊</button>}<p>{m.text}</p>{m.restaurants && !m.catalog && <ChatRestaurantCards results={m.restaurants} onSelect={restaurant => setInput(`Show me the menu for ${restaurant.name}`)} />}{m.catalog && <ChatCatalogCards groups={m.catalog} onAdd={addDisplayedDish} onAsk={dish => setInput(`Tell me more about ${dish.name}`)} busyDishId={addingDishId} />}{m.menu && <MysteryMenuCard menu={m.menu} onAdd={addDisplayedDish} onAsk={dish => setInput(`Tell me more about ${dish.name}`)} busyDishId={addingDishId} />}{m.preview && <PreviewCard preview={m.preview} onConfirm={() => void confirm(m.preview!)} busy={busy} />}</div></div>)}{profileForm && <div className="message-row assistant"><div className="avatar">✦</div><div className="message-bubble">{profileForm.kind === 'allergens' ? <AllergyChatForm initial={user.allergens} busy={profileFormBusy} error={profileFormError} onSave={allergens => void saveProfileForm({ allergens })} /> : <AddressChatForm initial={user.address} busy={profileFormBusy} error={profileFormError} onSave={address => void saveProfileForm({ address })} />}</div></div>}{busy && <div className="message-row assistant"><div className="avatar">✦</div><div className="typing"><i /><i /><i /></div></div>}</div>{error && <div className="error-banner">{error}{failedMessage && <button className="text-button" onClick={() => void send(failedMessage, false)}>Retry</button>}</div>}<form className="chat-composer" onSubmit={e => { e.preventDefault(); void send(); }}><input value={input} onChange={e => setInput(e.target.value)} placeholder="Tell Twiggy what you feel like eating…" aria-label="Message Twiggy" /><button className={listening ? 'voice-button listening' : 'voice-button'} type="button" onClick={toggleVoiceInput} disabled={busy} aria-label={listening ? 'Stop listening' : 'Speak to Twiggy'} aria-pressed={listening}>{listening ? '■' : '🎙'}</button><button className="send-button" disabled={busy || !input.trim()} aria-label="Send message">↑</button></form><p className="composer-note">Tap the mic to speak in English or Hinglish. Twiggy can reply aloud while you keep your hands free.</p></div><aside className="chat-aside"><div className="aside-card genie-card"><div className="genie-spark">✦</div><h3>Smart by design</h3><p>Diet-aware, allergen-conscious and always transparent about your total.</p><div className="mini-rule" /><span className="status-dot" /> <small>Backend guardrails active</small></div><div className="aside-card"><span className="eyebrow">QUICK START</span><h3>Try saying…</h3><button className="quick-link" onClick={() => void send('Find vegetarian restaurants near me within my budget')}>Find vegetarian restaurants <span>→</span></button><button className="quick-link" onClick={() => void send('Add two dishes')}>Add two dishes <span>→</span></button><button className="quick-link" onClick={() => void send('Preview my order')}>Preview my order <span>→</span></button></div></aside>{wheelOpen && <MysteryWheel busy={mysteryBusy} onSpin={() => void spinMystery()} onClose={() => setWheelOpen(false)} />}</div>;
}

type MealQuizAnswers = {
  mood: string;
  hunger: string;
  cuisines: string[];
  spice: string;
  meal: string;
  budget: number;
  priority: string;
};

type MealCombo = {
  restaurant: Restaurant;
  dishes: Dish[];
  total: number;
  etaMinutes: number | null;
  reason: string;
};

const mealQuizQuestions = [
  { key: 'mood', title: 'What kind of food mood are you in?', subtitle: 'Pick the feeling you want on your plate.', multi: false, options: [['comforting', 'Comforting', 'A warm, familiar favourite', '☁'], ['fresh', 'Fresh & light', 'Bright, easy and not too heavy', '✿'], ['celebratory', 'Treat myself', 'Something that feels a little special', '✦'], ['adventurous', 'Surprise me', 'A delicious detour from the usual', '✧']] },
  { key: 'hunger', title: 'How hungry are you?', subtitle: 'This helps size your meal combination.', multi: false, options: [['light', 'Just peckish', 'One satisfying dish is enough', '◌'], ['regular', 'Properly hungry', 'A balanced two-dish meal', '◒'], ['hungry', 'Very hungry', 'Bring on a generous spread', '◉']] },
  { key: 'cuisines', title: 'Which cravings are calling?', subtitle: 'Choose one or more; we’ll look across real menus.', multi: true, options: [['South Indian', 'South Indian', 'Dosa, vada and comforting classics', '🥥'], ['North Indian', 'North Indian', 'Rich, fragrant and homely', '🍛'], ['Chinese', 'Chinese', 'Wok-tossed favourites', '🥢'], ['Street Food', 'Street food', 'Fun, punchy and snackable', '🥙'], ['Desserts', 'Desserts', 'End on a sweet note', '🍮']] },
  { key: 'spice', title: 'How much fire can you handle?', subtitle: 'We’ll keep the dish-level spice filter honest.', multi: false, options: [['1', 'Gentle', 'Keep it mild', '🌿'], ['3', 'Balanced', 'A little kick is perfect', '🌶'], ['5', 'Bring the heat', 'I want the spiciest eligible picks', '🔥']] },
  { key: 'meal', title: 'What are we building?', subtitle: 'Choose the moment this meal is for.', multi: false, options: [['breakfast', 'Breakfast', 'Start the day deliciously', '☀'], ['lunch', 'Lunch', 'A midday reset', '◫'], ['dinner', 'Dinner', 'Wind down with a proper meal', '☾'], ['snack', 'Snack attack', 'A little something in between', '✦']] },
  { key: 'budget', title: 'What’s your happy spend?', subtitle: 'Your complete combination will stay within this amount.', multi: false, options: [['250', 'Under ₹250', 'A clever, cosy pick', '₹'], ['400', 'Under ₹400', 'Room for a fuller meal', '₹₹'], ['600', 'Under ₹600', 'Let’s make it memorable', '₹₹₹']] },
  { key: 'priority', title: 'What should Twiggy optimise for?', subtitle: 'The final nudge for your personalised shortlist.', multi: false, options: [['beloved', 'Most-loved', 'Prioritise stronger ratings', '★'], ['quick', 'Quickest', 'Prioritise the lowest verified ETA', '⌁'], ['discover', 'A discovery', 'Show me a new-feeling option', '✧']] },
] as const;

function PerfectMealView({ user, onCartChange, onOpenChat }: { user: User; onCartChange: (cart: Cart | null) => void; onOpenChat: (prompt: string) => void }) {
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<MealQuizAnswers>({ mood: '', hunger: '', cuisines: [], spice: '', meal: '', budget: user.defaultBudget || 400, priority: '' });
  const [combos, setCombos] = useState<MealCombo[]>([]);
  const [busy, setBusy] = useState(false);
  const [busyCombo, setBusyCombo] = useState<number>();
  const [error, setError] = useState('');

  // Results use a sentinel step after the last question; keep question-derived
  // state safe while the result branch renders.
  const question = mealQuizQuestions[Math.min(step, mealQuizQuestions.length - 1)];
  const selected = question.key === 'cuisines' ? answers.cuisines : String(answers[question.key as keyof MealQuizAnswers] ?? '');
  const canContinue = Array.isArray(selected) ? selected.length > 0 : Boolean(selected);
  function choose(value: string) {
    if (question.key === 'cuisines') {
      setAnswers(old => ({ ...old, cuisines: old.cuisines.includes(value) ? old.cuisines.filter(item => item !== value) : [...old.cuisines, value] }));
      return;
    }
    setAnswers(old => ({ ...old, [question.key]: question.key === 'budget' ? Number(value) : value }));
  }
  async function reveal() {
    setBusy(true); setError('');
    try {
      const cuisines = answers.cuisines.length > 0 ? answers.cuisines : [undefined];
      const maxSpice = answers.spice && answers.spice !== '5' ? Number(answers.spice) : undefined;
      const searches = await Promise.all(cuisines.map(cuisine => api.search(new URLSearchParams({ city: user.city, open_only: 'true', budget: String(answers.budget), ...(cuisine ? { cuisine } : {}) }).toString())));
      const restaurants = [...new Map(searches.flatMap(result => result.restaurants).map(result => [result.restaurant.id, result])).values()]
        .sort((a, b) => answers.priority === 'quick'
          ? (a.eta.etaMinutes ?? Number.MAX_SAFE_INTEGER) - (b.eta.etaMinutes ?? Number.MAX_SAFE_INTEGER)
          : b.restaurant.rating - a.restaurant.rating)
        .slice(0, 12);
      const menus = await Promise.all(restaurants.map(async result => ({ result, menu: await api.menu(result.restaurant.id, new URLSearchParams({ max_price: String(answers.budget), ...(maxSpice !== undefined ? { max_spice: String(maxSpice) } : {}) }).toString()) })));
      const desiredCount = answers.hunger === 'hungry' ? 3 : answers.hunger === 'regular' ? 2 : 1;
      const next = menus.map(({ result, menu }) => {
        // Search results already contain the same database-backed eligible dishes;
        // use them as a safe fallback if a menu response is temporarily empty.
        const availableDishes = menu.dishes.length > 0 ? menu.dishes : (result.dishes ?? []).filter(dish => maxSpice === undefined || dish.spice_level <= maxSpice);
        const picked = selectMealDishes(availableDishes, answers.budget, desiredCount, answers.priority as 'beloved' | 'quick' | 'discover', answers.spice === '5');
        if (picked.length === 0) return undefined;
        return { restaurant: menu.restaurant, dishes: picked, total: picked.reduce((sum, dish) => sum + dish.price, 0), etaMinutes: result.eta.etaMinutes, reason: `A ${answers.mood} ${answers.meal} pick that fits your ₹${answers.budget} budget. The menu was checked against your saved ${user.diet} profile and allergies before it was suggested.` };
      }).filter((combo): combo is MealCombo => Boolean(combo)).slice(0, 3);
      if (next.length === 0) throw new Error('I could not find a complete menu combination within those answers. Try a wider budget or another craving.');
      setCombos(next); setStep(mealQuizQuestions.length);
    } catch (e) { setError(e instanceof Error ? e.message : 'The meal quiz could not find a verified combination'); }
    finally { setBusy(false); }
  }
  async function addCombo(combo: MealCombo, index: number) {
    setBusyCombo(index); setError('');
    try { let latest: Cart | null = null; for (const dish of combo.dishes) latest = (await api.add(dish.id, 1)).cart; onCartChange(latest); }
    catch (e) { setError(e instanceof Error ? e.message : 'That meal could not be added; the backend kept your cart safe'); }
    finally { setBusyCombo(undefined); }
  }
  function restart() { setStep(0); setCombos([]); setError(''); setAnswers({ mood: '', hunger: '', cuisines: [], spice: '', meal: '', budget: user.defaultBudget || 400, priority: '' }); }
  if (combos.length > 0) return <div className="perfect-meal-view"><div className="perfect-meal-hero"><span className="eyebrow">YOUR FOOD PERSONALITY, SERVED</span><h2>Your perfect meal is ready.</h2><p>Every dish below comes from a real open restaurant menu and was checked against your profile.</p></div>{error && <div className="error-banner">{error}</div>}<div className="meal-combo-grid">{combos.map((combo, index) => <article className="meal-combo-card" key={combo.restaurant.id}><div className="meal-combo-top"><span className="meal-combo-number">0{index + 1}</span><div><span className="eyebrow">PERSONALISED PICK</span><h3>{combo.restaurant.name}</h3><p>{combo.restaurant.cuisine} · ★ {combo.restaurant.rating.toFixed(1)} · {combo.etaMinutes === null ? 'ETA unavailable until an address is saved' : `ETA ${combo.etaMinutes} min`}</p></div></div><div className="meal-combo-dishes">{combo.dishes.map(dish => <div key={dish.id}><span>{dish.name}</span><strong>{money(dish.price)}</strong></div>)}</div><div className="meal-combo-total"><span>Total</span><strong>{money(combo.total)}</strong></div><p className="meal-combo-reason">✦ {combo.reason}</p><div className="meal-combo-actions"><button className="button primary" onClick={() => void addCombo(combo, index)} disabled={busyCombo !== undefined}>{busyCombo === index ? 'Adding…' : 'Add entire meal'}</button><button className="text-button" onClick={() => onOpenChat(`Customise the ${combo.restaurant.name} meal for me`)}>Customise in chat</button></div></article>)}</div><div className="perfect-meal-footer"><button className="button outline" onClick={restart}>↻ Play again</button><span className="muted">Want to tweak it? Ask Twiggy by text or voice.</span></div></div>;
  return <div className="perfect-meal-view"><div className="perfect-meal-hero"><span className="eyebrow">BUILD MY PERFECT MEAL · {step + 1}/{mealQuizQuestions.length}</span><h2>Let’s make a little food magic.</h2><p>Answer a few playful questions and Twiggy will build a real, profile-safe meal shortlist.</p></div><div className="meal-progress" aria-label={`Question ${step + 1} of ${mealQuizQuestions.length}`}>{mealQuizQuestions.map((_, index) => <i className={index <= step ? 'active' : ''} key={index} />)}</div><section className="meal-question-card"><div className="meal-question-heading"><button className="back-button" type="button" onClick={() => setStep(current => Math.max(0, current - 1))} disabled={step === 0}>← Back</button><span>{step + 1} of {mealQuizQuestions.length}</span></div><h3>{question.title}</h3><p>{question.subtitle}</p><div className="meal-option-grid">{question.options.map(([value, label, description, icon]) => { const isSelected = Array.isArray(selected) ? selected.includes(value) : selected === value; return <button type="button" className={isSelected ? 'meal-option selected' : 'meal-option'} key={value} onClick={() => choose(value)}><span className="meal-option-icon">{icon}</span><span><strong>{label}</strong><small>{description}</small></span>{isSelected && <b>✓</b>}</button>; })}</div>{error && <div className="error-banner">{error}</div>}<div className="meal-question-footer"><span className="muted">{question.multi ? 'Choose as many as you like' : 'Choose one to continue'}</span><button className="button primary" type="button" disabled={!canContinue || busy} onClick={() => step === mealQuizQuestions.length - 1 ? void reveal() : setStep(current => current + 1)}>{busy ? 'Finding your matches…' : step === mealQuizQuestions.length - 1 ? 'Reveal my meal ✦' : 'Next →'}</button></div></section></div>;
}

function ExploreView({ onCartChange }: { onCartChange: (cart: Cart | null) => void }) {
  const [results, setResults] = useState<SearchResult[]>([]); const [query, setQuery] = useState({ cuisine: '', max_eta: '', max_price: '' }); const [selected, setSelected] = useState<{ restaurant: Restaurant; dishes: Dish[] }>(); const [loading, setLoading] = useState(false); const [notice, setNotice] = useState(''); const [addedDishId, setAddedDishId] = useState<string>();
  async function search() { setLoading(true); setNotice(''); try { const params = new URLSearchParams({ open_only: 'true' }); if (query.cuisine) params.set('cuisine', query.cuisine); if (query.max_eta) params.set('max_eta', query.max_eta); if (query.max_price) params.set('budget', query.max_price); setResults((await api.search(params.toString())).restaurants); } catch (e) { setNotice(e instanceof Error ? e.message : 'Search failed'); } finally { setLoading(false); } }
  useEffect(() => { void search(); }, []);
  async function openMenu(id: string) { try { setSelected(await api.menu(id)); } catch (e) { setNotice(e instanceof Error ? e.message : 'Menu unavailable'); } }
  async function add(dish: Dish) { try { const result = await api.add(dish.id, 1); onCartChange(result.cart); setAddedDishId(dish.id); setNotice(`${dish.name} added to your cart · quantity ${result.cart.items.find(item => item.dishId === dish.id)?.quantity || 1}`); } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not add that dish'); } }
  return <div className="explore-view"><div className="section-heading"><div><span className="eyebrow">DISCOVER</span><h2>Find your next favourite</h2><p className="muted">Curated by your profile, ranked by rating and ETA.</p></div><button className="button outline" onClick={() => void search()}>↻ Refresh</button></div><div className="filter-bar"><input placeholder="Cuisine e.g. South Indian" value={query.cuisine} onChange={e => setQuery({ ...query, cuisine: e.target.value })} /><input type="number" placeholder="Max budget ₹" value={query.max_price} onChange={e => setQuery({ ...query, max_price: e.target.value })} /><input type="number" placeholder="Max ETA min" value={query.max_eta} onChange={e => setQuery({ ...query, max_eta: e.target.value })} /><button className="button dark" onClick={() => void search()}>Search</button></div>{notice && <div className="notice">{notice}</div>}{loading ? <div className="loading-grid">{[1, 2, 3].map(i => <div className="skeleton" key={i} />)}</div> : <div className="restaurant-grid">{results.map(result => <article className="restaurant-card" key={result.restaurant.id} onClick={() => void openMenu(result.restaurant.id)}><div className="restaurant-image"><span>{result.restaurant.cuisine.slice(0, 1)}</span><label>{result.restaurant.is_open ? 'OPEN' : 'CLOSED'}</label></div><div className="card-body"><div className="card-title"><h3>{result.restaurant.name}</h3><span className="rating">★ {result.restaurant.rating.toFixed(1)}</span></div><p>{result.restaurant.cuisine} · {result.restaurant.city}</p><div className="card-meta"><span>⌁ {result.eta.etaMinutes ?? '—'} min</span><span>{'₹'.repeat(result.restaurant.price_band)}</span><button onClick={e => { e.stopPropagation(); void openMenu(result.restaurant.id); }}>View menu →</button></div></div></article>)}</div>}{selected && <div className="modal-backdrop" onClick={() => setSelected(undefined)}><div className="menu-modal" onClick={e => e.stopPropagation()}><button className="modal-close" onClick={() => setSelected(undefined)}>×</button><span className="eyebrow">{selected.restaurant.cuisine.toUpperCase()}</span><h2>{selected.restaurant.name}</h2><p className="muted">{selected.restaurant.description}</p><VisualDishGrid dishes={selected.dishes} cuisine={selected.restaurant.cuisine} addedDishId={addedDishId} onAdd={add} onAsk={dish => setNotice(`Ask Twiggy in chat about ${dish.name}.`)} /></div></div>}</div>;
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

function GroupOrderView({ user, initialToken }: { user: User; initialToken?: string }) {
  const storageKey = `twiggy_group_${user.id}`;
  const [shareToken, setShareToken] = useState(() => initialToken || localStorage.getItem(storageKey) || '');
  const [group, setGroup] = useState<GroupOrder>();
  const [joinToken, setJoinToken] = useState(initialToken || '');
  const [restaurants, setRestaurants] = useState<Array<{ restaurant: Restaurant; compatibleDishCount: number }>>([]);
  const [menu, setMenu] = useState<{ restaurant: Restaurant; dishes: Dish[] }>();
  const [dishId, setDishId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [preview, setPreview] = useState<import('./api').GroupPreview>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  async function load(token = shareToken) {
    if (!token) return;
    try { setGroup((await api.groupOrder(token)).group); } catch (e) { setError(e instanceof Error ? e.message : 'Group order unavailable'); }
  }
  async function create() {
    setBusy(true); setError(''); setNotice('');
    try { const result = await api.createGroupOrder(); setShareToken(result.shareToken); localStorage.setItem(storageKey, result.shareToken); setJoinToken(result.shareToken); setGroup(result.group); setMenu(undefined); setPreview(undefined); setNotice('Group order created. Share the invite link with your friends.'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not create group order'); }
    finally { setBusy(false); }
  }
  async function join() {
    const token = joinToken.trim().split('groupToken=').pop() || '';
    if (!token) { setError('Paste a valid group invite link or token.'); return; }
    setBusy(true); setError('');
    try { const result = await api.joinGroupOrder(token); setShareToken(token); localStorage.setItem(storageKey, token); setGroup(result.group); setMenu(undefined); setPreview(undefined); setNotice('You joined the group order.'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not join group order'); }
    finally { setBusy(false); }
  }
  async function loadCompatibleRestaurants() {
    if (!shareToken) return;
    try { setRestaurants((await api.groupCompatibleRestaurants(shareToken)).restaurants); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not find compatible restaurants'); }
  }
  async function openMenu(restaurantId: string) {
    try { setBusy(true); setMenu(await api.menu(restaurantId)); setRestaurants(current => current.filter(result => result.restaurant.id === restaurantId)); setNotice('Restaurant selected. Add dishes for everyone from its menu.'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Menu unavailable'); }
    finally { setBusy(false); }
  }
  async function addDish() {
    if (!shareToken || !dishId.trim()) return;
    setBusy(true); setError(''); setNotice('');
    try { setGroup((await api.addGroupItem(shareToken, dishId.trim(), Number(quantity))).group); setNotice('Added to the shared cart. Every member policy was rechecked.'); setDishId(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'That dish cannot be added for this group'); }
    finally { setBusy(false); }
  }
  async function updateItem(itemId: string, nextQuantity: number) {
    if (!shareToken) return;
    try { setGroup((await api.updateGroupItem(shareToken, itemId, nextQuantity)).group); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not update that item'); }
  }
  async function removeItem(itemId: string) {
    if (!shareToken) return;
    try { setGroup((await api.removeGroupItem(shareToken, itemId)).group); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not remove that item'); }
  }
  async function makePreview() {
    if (!shareToken) return;
    setBusy(true); setError(''); setNotice('');
    try { setPreview(await api.previewGroup(shareToken)); setNotice('Group total verified. Review it, then explicitly confirm to place.'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not preview the group order'); }
    finally { setBusy(false); }
  }
  async function place() {
    if (!shareToken || !preview) return;
    setBusy(true); setError('');
    try { await api.placeGroup(shareToken, preview.confirmationId); setPreview(undefined); setGroup(current => current ? { ...current, status: 'CHECKED_OUT' } : current); setNotice('Group order placed successfully. It is now in the host’s Orders.'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Group order could not be placed'); }
    finally { setBusy(false); }
  }
  async function copyInvite() {
    if (!shareToken) return;
    const link = `${window.location.origin}${window.location.pathname}?groupToken=${encodeURIComponent(shareToken)}`;
    try { await navigator.clipboard.writeText(link); setNotice('Invite link copied.'); }
    catch { setNotice(link); }
  }
  useEffect(() => { if (initialToken) void join(); else if (shareToken) void load(shareToken); }, []);
  useEffect(() => { if (shareToken) localStorage.setItem(storageKey, shareToken); }, [shareToken, storageKey]);
  useEffect(() => {
    if (!shareToken) return;
    void loadCompatibleRestaurants();
    const timer = window.setInterval(() => { void load(); }, 5000);
    return () => window.clearInterval(timer);
  }, [shareToken]);
  return <div className="group-order-view"><div className="section-heading"><div><span className="eyebrow">TOGETHER TASTES BETTER</span><h2>Group order</h2><p className="muted">Build one shared cart while Twiggy checks every member’s preferences.</p></div><span className="group-live-pill"><i /> Live shared cart</span></div>{notice && <div className="notice">{notice}</div>}{error && <div className="error-banner">{error}</div>} {!group ? <div className="group-start-card"><div className="group-icon">⌁</div><h3>Start a table for your friends</h3><p>Everyone joins with their own account. Their name, diet and allergies stay separate, and dishes are admitted only when they fit the group.</p><div className="group-actions"><button className="button primary" onClick={() => void create()} disabled={busy}>{busy ? 'Creating…' : 'Create group order'}</button><div className="group-join"><input value={joinToken} onChange={e => setJoinToken(e.target.value)} placeholder="Paste invite link or token" aria-label="Group invite link" /><button className="button outline" onClick={() => void join()} disabled={busy}>Join</button></div></div></div> : <div className="group-grid"><section className="group-main"><div className="group-card group-invite"><div><span className="eyebrow">YOUR PRIVATE TABLE</span><h3>Invite your people</h3><p className="muted">Share the link. Friends must sign in before they can join or change the cart.</p></div><div className="group-actions-inline"><button className="button primary" onClick={() => void makePreview()} disabled={busy || group.items.length === 0} title={group.items.length === 0 ? 'Add dishes to enable checkout' : 'Review and place the group order'}>{busy ? 'Checking cart…' : 'Place Group Order'}</button><button className="button dark" onClick={() => void copyInvite()}>Copy invite link</button><button className="button outline small" onClick={() => { localStorage.removeItem(storageKey); setGroup(undefined); setShareToken(''); setMenu(undefined); setRestaurants([]); setPreview(undefined); setNotice(''); }}>Start new group</button></div></div><div className="group-card"><div className="group-card-heading"><div><span className="eyebrow">MEMBERS</span><h3>{group.members.length} at the table</h3></div><button className="button outline small" onClick={() => void loadCompatibleRestaurants()}>Change restaurant</button></div><div className="group-members">{group.members.map(member => <div className="group-member" key={member.userId}><span className="group-member-avatar">{member.name.slice(0, 1).toUpperCase()}</span><div><strong>{member.name}{member.userId === user.id ? ' · you' : ''}</strong><small>{member.diet} · {member.allergens.length ? `avoids ${member.allergens.join(', ')}` : 'no saved allergens'} · budget ₹{member.defaultBudget}</small></div></div>)}</div></div>{menu ? <div className="group-card group-menu-card"><div className="group-card-heading"><div><span className="eyebrow">MENU</span><h3>{menu.restaurant.name}</h3></div><span className="open-pill">OPEN</span></div><div className="group-menu-list">{menu.dishes.map(dish => <div className="group-menu-line" key={dish.id}><div><strong>{dish.name}</strong><small>₹{dish.price} · {dish.veg_type}{dish.jain_friendly ? ' · Jain-friendly' : ''}</small></div><button className="button primary small" disabled={busy} onClick={() => { setDishId(dish.id); setBusy(true); void api.addGroupItem(shareToken, dish.id, 1).then(result => { setGroup(result.group); setNotice('Added to the shared cart.'); }).catch(e => setError(e instanceof Error ? e.message : 'That dish is not compatible with everyone')).finally(() => setBusy(false)); }}>Add</button></div>)}</div></div> : <div className="group-card"><div className="group-card-heading"><div><span className="eyebrow">CHOOSE TOGETHER</span><h3>Compatible restaurants</h3></div></div>{restaurants.length === 0 ? <p className="muted small-text">No restaurant currently has a dish compatible with everyone’s saved restrictions.</p> : <div className="group-restaurant-list">{restaurants.map(result => <button className="group-restaurant" key={result.restaurant.id} onClick={() => void openMenu(result.restaurant.id)}><span><strong>{result.restaurant.name}</strong><small>{result.restaurant.cuisine} · ★ {result.restaurant.rating.toFixed(1)} · {result.compatibleDishCount} compatible dishes</small></span><b>→</b></button>)}</div>}</div>}</section><aside className="group-card group-cart"><span className="eyebrow">SHARED CART</span><h3>{group.restaurant?.name || 'Choose a restaurant'}</h3>{group.items.length === 0 ? <div className="group-empty"><span>✦</span><p>Your table is empty. Choose a compatible restaurant and add a dish.</p></div> : <div className="group-cart-items">{group.items.map(item => <div className="group-cart-item" key={item.itemId}><div><strong>{item.quantity} × {item.name}</strong><small>Added by {item.addedByName}</small></div><div className="group-cart-price"><b>₹{item.lineTotal}</b><div><button onClick={() => void updateItem(item.itemId, item.quantity + 1)} aria-label={`Increase ${item.name}`}>+</button><button onClick={() => item.quantity > 1 ? void updateItem(item.itemId, item.quantity - 1) : void removeItem(item.itemId)} aria-label={`Remove ${item.name}`}>−</button></div></div></div>)}</div>}<div className="group-total"><span>Combined total</span><strong>₹{group.total}</strong></div>{preview && <div className="checkout-preview"><p className="muted small-text">{preview.members.length} members · ETA {preview.etaMinutes} min · address {preview.deliveryAddress.city}</p><PreviewCard preview={preview} onConfirm={() => void place()} busy={busy} /></div>}<small className="muted">Every member’s policy is rechecked and the total is recalculated before the explicit confirmation step.</small></aside></div>}</div>;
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

function App() {
  const initialGroupToken = typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('groupToken') || '';
  const [user, setUser] = useState<User | null>(null);
  const [showLanding, setShowLanding] = useState(true);
  const [tab, setTab] = useState<'chat' | 'explore' | 'meal' | 'cart' | 'orders' | 'group' | 'profile'>(initialGroupToken ? 'group' : 'chat');
  const [cart, setCart] = useState<Cart | null>(null); const [orders, setOrders] = useState<Order[]>([]); const [booting, setBooting] = useState(true); const [error, setError] = useState('');
  async function refreshCart() { try { setCart((await api.cart()).cart); } catch { /* session errors are handled by the visible auth boundary */ } }
  async function refreshOrders() { try { setOrders((await api.orders()).orders); } catch { /* keep existing view */ } }
  useEffect(() => { if (!api.token) { setBooting(false); return; } Promise.all([api.me(), api.cart(), api.orders()]).then(([me, cartResult, orderResult]) => { setUser(me.user); setCart(cartResult.cart); setOrders(orderResult.orders); }).catch(e => { api.logout(); setError(e instanceof Error ? e.message : 'Session expired'); }).finally(() => setBooting(false)); }, []);
  if (booting) return <Loader />;
  if (!user) return showLanding ? <LandingPage onStart={() => setShowLanding(false)} /> : <><AuthScreen onAuth={u => { setUser(u); void refreshCart(); void refreshOrders(); }} />{error && <div className="toast">{error}</div>}</>;
  return <div className="app-shell"><header className="topbar"><button className="mobile-menu" onClick={() => setTab(tab === 'chat' ? 'explore' : 'chat')}>☰</button><button className="brand brand-button" onClick={() => setTab('chat')}><span className="brand-mark">✦</span> Twiggy <em>Genie</em></button><nav><button className={tab === 'chat' ? 'active' : ''} onClick={() => setTab('chat')}>Genie</button><button className={tab === 'explore' ? 'active' : ''} onClick={() => setTab('explore')}>Explore</button><button className={tab === 'meal' ? 'active' : ''} onClick={() => setTab('meal')}>Perfect Meal</button><button className={tab === 'cart' ? 'active' : ''} onClick={() => setTab('cart')}>Cart {cart?.items.length ? <b>{cart.items.length}</b> : null}</button><button className={tab === 'group' ? 'active' : ''} onClick={() => setTab('group')}>Group</button><button className={tab === 'orders' ? 'active' : ''} onClick={() => { setTab('orders'); void refreshOrders(); }}>Orders</button></nav><div className="user-menu"><button className="user-avatar" onClick={() => setTab('profile')}>{initials(user)}</button><span>{user.name || 'You'}</span><button className="logout" onClick={() => { api.logout(); setUser(null); }}>↪</button></div></header><main className={`content ${tab === 'chat' ? 'content-chat' : ''}`}>{tab === 'chat' && <div hidden={tab !== 'chat'}><ChatView userId={user.id} user={user} onCartChange={c => setCart(c)} onOrdersChange={() => void refreshOrders()} onProfileChange={updatedUser => setUser(updatedUser)} /></div>}{tab === 'explore' && <ExploreView onCartChange={c => setCart(c)} />}{tab === 'meal' && <PerfectMealView user={user} onCartChange={c => setCart(c)} onOpenChat={prompt => { localStorage.setItem('twiggy_chat_prefill', prompt); setTab('chat'); }} />}{tab === 'cart' && <CartView cart={cart} onCartChange={c => setCart(c)} onOrdersChange={() => { void refreshOrders(); void refreshCart(); }} />}{tab === 'group' && <GroupOrderView user={user} initialToken={initialGroupToken} />}{tab === 'orders' && <OrdersView orders={orders} onRefresh={() => void refreshOrders()} />}{tab === 'profile' && <ProfileView user={user} onUpdate={u => { setUser(u); }} />}</main></div>;
}

// React's strict mode is intentionally omitted here: the API state is user-scoped and
// the explicit call sites above make every network action visible and auditable.
import { createRoot } from 'react-dom/client';
createRoot(document.getElementById('root')!).render(<App />);
