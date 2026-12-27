import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import { Bot, Check, ChevronRight, Copy, LogOut, Minus, Plus, ShoppingCart, Sparkles, UserRound, X } from 'lucide-react'
import { API, authenticatedRequest, clearSession, getToken, publicRequest, saveSession } from './auth'

const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']
const diets = ['veg', 'jain', 'eggetarian', 'nonveg']
const profileDiets = ['Veg', 'Non-Veg', 'Vegan', 'Eggetarian']
const prompts = ['Spicy veg under ₹300, no peanuts', 'Find vegetarian dinner nearby', 'Show me the current cart', 'Something sweet for dessert']

type Profile = { user_id?: string; name?: string; email?: string; city?: string; address?: string; diet?: string; allergens?: string[]; budget?: number; spice_level?: string }
type CartItem = { dish_id: string; name: string; price: number; quantity: number }
type Cart = { items?: CartItem[]; subtotal?: number; total?: number; restaurant_id?: string | null; restaurant_name?: string | null }
const emptyCart = (): Cart => ({ items: [], subtotal: 0, total: 0, restaurant_id: null, restaurant_name: null })
type Trace = { name: string; args?: unknown; result?: unknown; summary?: string }
type Turn = { id: number; role: 'user' | 'assistant'; text: string; trace: Trace[] }
type Theme = 'white' | 'black'

function cleanAssistantText(text: string) {
  return text
    .replace(/Tool[- ]call trace[\s\S]*$/i, '')
    .replace(/```(?:json)?[\s\S]*?(?:```|$)/gi, '')
    .replace(/^\s*\{[^}\n]*\}\s*$/gm, '')
    .replace(/^\s*\{[\s\S]*?\}\s*$/gm, '')
    .replace(/(?:^|\n)\s*\{[\s\S]*?\}\s*(?=\n|$)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function chatStorageKey(profile: Profile, token: string) {
  let claims: any = {}
  try {
    const encoded = token.split('.')[1]
    if (encoded) claims = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/').padEnd(encoded.length + (4 - encoded.length % 4) % 4, '=')))
  } catch {}
  const identity = profile.user_id || profile.email || claims.user_id || claims.sub || claims.email
  return identity ? `twiggy_chat_${String(identity)}` : ''
}

function loadTurns(key: string): Turn[] {
  if (!key) return []
  try {
    const stored = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(stored) ? stored : []
  } catch { return [] }
}

export default function App() {
  const [token, setToken] = useState(getToken())
  const [profile, setProfile] = useState<Profile>(() => { try { return JSON.parse(localStorage.getItem('twiggy_profile') || '{}') } catch { return {} } })
  const [theme, setTheme] = useState<Theme>(() => localStorage.getItem('twiggy_theme') === 'black' ? 'black' : 'white')
  const [authOpen, setAuthOpen] = useState(false)
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login')
  const [view, setView] = useState<'chat' | 'profile'>('chat')
  const [turns, setTurns] = useState<Turn[]>(() => loadTurns(chatStorageKey(profile, token)))
  const [message, setMessage] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [cart, setCart] = useState<Cart>({})
  const [orders, setOrders] = useState<any[]>([])
  const [error, setError] = useState('')
  const [confirmationId, setConfirmationId] = useState('')
  const [cartOpen, setCartOpen] = useState(false)
  const [ordersOpen, setOrdersOpen] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const [themeOpen, setThemeOpen] = useState(false)
  const [toast, setToast] = useState('')
  const [copied, setCopied] = useState<number | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)

  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('twiggy_theme', theme) }, [theme])
  useEffect(() => {
    const key = chatStorageKey(profile, token)
    if (!key) return
    if (turns.length) localStorage.setItem(key, JSON.stringify(turns))
    else localStorage.removeItem(key)
  }, [turns, profile, token])
  const persistSession = (nextToken: string, nextProfile: Profile) => {
    saveSession(nextToken, nextProfile)
    setToken(nextToken)
    setProfile(nextProfile)
    setTurns(loadTurns(chatStorageKey(nextProfile, nextToken)))
    setAuthOpen(false)
    setView('chat')
  }
  const loadProfile = async () => {
    if (!token) return
    try { const body = await authenticatedRequest('/api/auth/me'); const next = body.user || body; setProfile(next); localStorage.setItem('twiggy_profile', JSON.stringify(next)) }
    catch (e) { if ((e as Error).message.includes('401') || (e as Error).message.includes('bearer')) { setToken(''); setProfile({}); setCart({}); setOrders([]); setAuthOpen(false) } }
  }
  const refreshCart = async () => { if (!token) return; try { const next = await authenticatedRequest('/api/cart'); setCart(next?.items ? next : emptyCart()) } catch { setCart(emptyCart()) } }
  const refreshOrders = async () => { if (!token) return; try { setOrders(await authenticatedRequest('/api/orders')) } catch { setOrders([]) } }

  useEffect(() => {
    const onExpired = () => { setToken(''); setProfile({}); setCart({}); setOrders([]); setAuthOpen(false); setAccountOpen(false); setCartOpen(false); setOrdersOpen(false); setView('chat') }
    window.addEventListener('twiggy-auth-expired', onExpired)
    return () => window.removeEventListener('twiggy-auth-expired', onExpired)
  }, [])
  useEffect(() => { if (token) { loadProfile(); refreshCart(); refreshOrders() } }, [token])
  useEffect(() => { if (!token) return; const timer = window.setInterval(refreshOrders, 5000); return () => window.clearInterval(timer) }, [token])
  useEffect(() => { messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [turns, streaming])
  useEffect(() => {
    const close = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setAuthOpen(false); setCartOpen(false); setOrdersOpen(false); setAccountOpen(false); setThemeOpen(false)
    }
    window.addEventListener('keydown', close); return () => window.removeEventListener('keydown', close)
  }, [])

  const sendMessage = async (text: string) => {
    const activeToken = getToken()
    if (!activeToken) { setAuthMode('login'); setAuthOpen(true); return }
    if (!text.trim() || streaming) return
    setStreaming(true); setError('')
    const userTurn: Turn = { id: Date.now(), role: 'user', text, trace: [] }
    const assistantTurn: Turn = { id: Date.now() + 1, role: 'assistant', text: '', trace: [] }
    setTurns(prev => [...prev, userTurn, assistantTurn]); setMessage('')
    try {
      const history = turns.slice(-12).map(t => ({ role: t.role === 'assistant' ? 'assistant' : 'user', content: t.text }))
      const response = await fetch(`${API}/api/chat/stream`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${activeToken}` }, body: JSON.stringify({ message: text, history }) })
      if (response.status === 401) { clearSession(); setToken(''); setProfile({}); setAuthOpen(false); throw new Error('Missing bearer token') }
      if (!response.ok || !response.body) throw new Error(`Chat failed (${response.status})`)
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let activeTools: Trace[] = []; let assistantText = ''
      const consume = (payload: string) => payload.split('\n\n').filter(Boolean).forEach(block => {
        const line = block.split('\n').find(l => l.startsWith('data: '))
        if (!line) return
        const envelope = JSON.parse(line.slice(6)); const event = envelope.event; const data = envelope.data
        if (event === 'token') { assistantText += data; setTurns(prev => prev.map(t => t.id === assistantTurn.id ? { ...t, text: assistantText } : t)) }
        else if (event === 'tool_call') { activeTools.push({ name: data.name, args: data.args }); setTurns(prev => prev.map(t => t.id === assistantTurn.id ? { ...t, trace: [...activeTools] } : t)); refreshCart() }
        else if (event === 'tool_result') {
          const index = [...activeTools].reverse().findIndex(t => t.name === data.name); const actual = index >= 0 ? activeTools.length - 1 - index : -1
          if (actual >= 0) activeTools[actual] = { ...activeTools[actual], result: data.result, summary: data.summary }
          if (data.name === 'preview_order' && data.result?.confirmation_id) setConfirmationId(data.result.confirmation_id)
          setTurns(prev => prev.map(t => t.id === assistantTurn.id ? { ...t, trace: [...activeTools] } : t)); refreshCart()
        } else if (event === 'cart_updated') refreshCart()
        else if (event === 'done') { refreshCart(); refreshOrders() }
      })
      while (true) {
        const { done, value } = await reader.read(); buffer += decoder.decode(value || new Uint8Array(), { stream: !done })
        const complete = buffer.lastIndexOf('\n\n'); if (complete >= 0) { consume(buffer.slice(0, complete + 2)); buffer = buffer.slice(complete + 2) }
        if (done) break
      }
      if (buffer) consume(buffer)
    } catch (e) { setError((e as Error).message) } finally { setStreaming(false); refreshCart(); refreshOrders() }
  }
  const updateCart = async (item: CartItem, quantity: number) => { try { await authenticatedRequest('/api/cart/items', { method: 'POST', body: JSON.stringify({ dish_id: item.dish_id, quantity }) }); await refreshCart() } catch (e) { setError((e as Error).message) } }
  const clearCart = async () => {
    setCart(emptyCart())
    try {
      await Promise.all((cart.items || []).map(item => authenticatedRequest(`/api/cart/items/${item.dish_id}`, { method: 'DELETE' })))
      setCart(emptyCart())
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const cancelOrder = async (id: string) => { try { await authenticatedRequest(`/api/orders/${id}/cancel`, { method: 'POST', body: '{}' }); await refreshOrders() } catch (e) { setError((e as Error).message) } }
  const logout = () => {
    const key = chatStorageKey(profile, token)
    if (key) localStorage.removeItem(key)
    setTurns([])
    clearSession()
    setToken('')
    setProfile({})
    setCart({})
    setOrders([])
    setAuthOpen(false)
    setAccountOpen(false)
    setCartOpen(false)
    setOrdersOpen(false)
    setThemeOpen(false)
    setView('chat')
  }
  const copyText = async (text: string, id: number) => { await navigator.clipboard.writeText(text); setCopied(id); window.setTimeout(() => setCopied(null), 1500) }
  const onComposerKey = (event: KeyboardEvent<HTMLTextAreaElement>) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendMessage(message) } }
  const total = cart.items?.length ? (cart.total ?? cart.subtotal ?? cart.items.reduce((sum, item) => sum + item.price * item.quantity, 0)) : 0
  const budget = profile.budget ?? 0
  const itemCount = cart.items?.reduce((sum, item) => sum + item.quantity, 0) ?? 0
  const firstName = (profile.name || profile.email || 'User').trim().split(/[\s@]+/, 1)[0]

  return <div className="app">
    <header className="topbar">
      <div className="navbar-left"><button type="button" className="brand" onClick={() => setView('chat')}><span className="brand-mark"><Sparkles size={18} /></span><b>Twiggy</b><span>Genie</span></button>{turns.length > 0 && <button type="button" className="new-chat-icon" title="New chat" aria-label="New chat" onClick={() => { const key = chatStorageKey(profile, token); if (key) localStorage.removeItem(key); setTurns([]) }}><Plus size={17} /></button>}</div>
      {!token ? <div className="auth-nav"><button type="button" className="nav-login" onClick={() => { setAuthMode('login'); setAuthOpen(true) }}>Log in</button><button type="button" className="nav-signup" onClick={() => { setAuthMode('signup'); setAuthOpen(true) }}>Sign up</button></div> :
        <div className="nav-actions"><button type="button" className="icon-button" aria-label="Open cart" onClick={() => setCartOpen(true)}><ShoppingCart size={20} /><span className="cart-count">{itemCount}</span></button>
          <div className="account-wrap"><button type="button" className="account-trigger" aria-label="Account menu" onClick={() => setAccountOpen(v => !v)}><UserRound size={19} /><span>{firstName}</span></button>
            {accountOpen && <div className="account-menu">
              <button type="button" onClick={() => { setView('profile'); setAccountOpen(false); setThemeOpen(false) }}><UserRound size={16} />Profile</button>
              <button type="button" onClick={() => { setOrdersOpen(true); setAccountOpen(false); refreshOrders() }}><ShoppingCart size={16} />Orders</button>
              <div className="theme-row" onMouseEnter={() => setThemeOpen(true)} onMouseLeave={() => setThemeOpen(false)}><button type="button" onClick={() => setThemeOpen(v => !v)}>Theme <ChevronRight size={15} /></button>{themeOpen && <div className="theme-submenu"><button type="button" className={theme === 'white' ? 'active' : ''} onClick={() => setTheme('white')}>Light Mode {theme === 'white' && <Check size={14} />}</button><button type="button" className={theme === 'black' ? 'active' : ''} onClick={() => setTheme('black')}>Dark Mode {theme === 'black' && <Check size={14} />}</button></div>}</div>
              <hr /><button type="button" className="logout-menu" onClick={logout}><LogOut size={16} />Log out</button>
            </div>}
          </div>
        </div>}
    </header>

    {view === 'profile' && token ? <ProfilePage profile={profile} onBack={() => setView('chat')} onSaved={(next) => { setProfile(next); localStorage.setItem('twiggy_profile', JSON.stringify(next)); setToast('Changes saved'); window.setTimeout(() => setToast(''), 2400) }} /> :
      <main className="workspace">
          <section className="chat-panel"><div className="chat-scroll"><div className="chat-content">{!turns.length && <div className="empty-chat"><div className="genie-orb"><Sparkles /></div><h1>Hi, what do you feel like eating today?</h1><p>Tell Genie a craving, budget, or dietary need.</p><div className="welcome-prompts">{prompts.map(prompt => <button type="button" key={prompt} onClick={() => sendMessage(prompt)}>{prompt}</button>)}</div></div>}
            {turns.map(turn => {
              const cleanText = turn.role === 'assistant' ? cleanAssistantText(turn.text) : turn.text
              return <div className={`turn ${turn.role}`} key={turn.id}>{turn.role === 'assistant' && <div className="avatar"><Bot size={16} /></div>}<div className="bubble">{turn.role === 'assistant' ? (cleanText ? <div className="markdown"><ReactMarkdown>{cleanText}</ReactMarkdown></div> : streaming ? <span className="typing-status"><span className="typing"><i /><i /><i /></span> Genie is checking...</span> : null) : turn.text}{turn.role === 'assistant' && cleanText && <button type="button" className="copy-message" title="Copy message" onClick={() => copyText(cleanText, turn.id)}>{copied === turn.id ? <Check size={14} /> : <Copy size={14} />}</button>}</div></div>
            })}
            <div ref={messagesEndRef} /></div></div>{confirmationId && <button type="button" className="confirm-button" onClick={() => sendMessage('yes, confirm and place it')}>Confirm &amp; Place Order</button>}{error && <div className="error">{error}</div>}<form className="composer" onSubmit={e => { e.preventDefault(); sendMessage(message) }}><textarea value={message} onChange={e => setMessage(e.target.value)} onKeyDown={onComposerKey} placeholder="Ask Genie..." disabled={streaming} rows={1} /><div className="composer-meta"><span>{message.length}/2000</span><button type="submit" disabled={streaming || !message.trim()}>Send</button></div></form></section>
      </main>}

    {cartOpen && <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setCartOpen(false) }}><aside className="drawer"><div className="drawer-head"><h2>Live Cart</h2><button type="button" className="close" onClick={() => setCartOpen(false)}><X size={18} /></button></div>{!cart.items?.length ? <p className="muted-empty">Your cart is ready for something delicious.</p> : cart.items.map(item => <div className="cart-item" key={item.dish_id}><div className="cart-item-main"><b>{item.name}</b><span>₹{item.price}</span></div><div className="quantity"><button type="button" onClick={() => updateCart(item, item.quantity - 1)}><Minus size={13} /></button><span>{item.quantity}</span><button type="button" onClick={() => updateCart(item, item.quantity + 1)}><Plus size={13} /></button></div></div>)}{cart.items?.length ? <><div className="totals"><div><span>Subtotal</span><b>₹{total}</b></div><div className="budget-row"><span>Budget {budget ? `₹${budget}` : '—'}</span><span>{budget ? `${Math.round(total / budget * 100)}%` : ''}</span></div><div className="budget-track"><i style={{ width: `${Math.min(100, budget ? total / budget * 100 : 0)}%` }} /></div></div><div className="drawer-actions"><button type="button" className="primary" onClick={() => { setCartOpen(false); sendMessage('checkout') }}>Checkout</button><button type="button" onClick={clearCart}>Clear cart</button></div></> : null}</aside></div>}
    {ordersOpen && <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setOrdersOpen(false) }}><aside className="drawer"><div className="drawer-head"><h2>Orders</h2><button type="button" className="close" onClick={() => setOrdersOpen(false)}><X size={18} /></button></div><button type="button" className="refresh" onClick={refreshOrders}>Refresh</button>{!orders.length ? <p className="muted-empty">No orders yet.</p> : orders.map(order => <div className="order-card" key={order.order_id}><div><b>{order.order_id}</b><span>₹{order.total}</span></div><div className="order-status">{order.status}</div>{!['OUT_FOR_DELIVERY','DELIVERED','CANCELLED'].includes(order.status) && <button type="button" onClick={() => cancelOrder(order.order_id)}>Cancel</button>}</div>)}</aside></div>}
    {authOpen && <div className="drawer-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setAuthOpen(false) }}><AuthModal mode={authMode} setMode={setAuthMode} persistSession={persistSession} close={() => setAuthOpen(false)} error={error} setError={setError} /></div>}
    {toast && <div className="toast">{toast}</div>}
  </div>
}

function ProfilePage({ profile, onBack, onSaved }: { profile: Profile; onBack: () => void; onSaved: (p: Profile) => void }) {
  const stored = (() => { try { return JSON.parse(localStorage.getItem('twiggy_profile') || '{}') } catch { return {} } })()
  const [draft, setDraft] = useState<Profile>({ ...profile, ...stored, allergens: profile.allergens || stored.allergens || [], spice_level: profile.spice_level || stored.spice_level || 'Medium' })
  const [customAllergy, setCustomAllergy] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const allergyOptions = ['Peanuts', 'Dairy', 'Gluten', 'Shellfish']
  const toggleAllergy = (value: string) => setDraft(d => ({ ...d, allergens: d.allergens?.includes(value) ? d.allergens.filter(v => v !== value) : [...(d.allergens || []), value] }))
  const save = async (e: FormEvent) => {
    e.preventDefault(); setSaving(true); setError('')
    const next = { ...draft, allergens: draft.allergens || [] }
    try {
      const backendPayload: any = { city: draft.city, address: draft.address, allergens: draft.allergens, budget: draft.budget }
      const normalized = (draft.diet || '').toLowerCase()
      if (!['vegan'].includes(normalized) && normalized) backendPayload.diet = normalized === 'eggetarian' ? 'eggetarian' : normalized === 'non-veg' ? 'nonveg' : normalized
      const body = await authenticatedRequest('/api/auth/me', { method: 'PATCH', body: JSON.stringify(backendPayload) })
      onSaved({ ...(body.user || body), name: draft.name, email: draft.email, spice_level: draft.spice_level })
    } catch (e) { setError((e as Error).message); onSaved(next) } finally { setSaving(false) }
  }
  const dietValue = draft.diet && ['veg','jain','eggetarian','nonveg'].includes(draft.diet.toLowerCase()) ? ({veg:'Veg',eggetarian:'Eggetarian',nonveg:'Non-Veg'} as any)[draft.diet.toLowerCase()] || 'Veg' : (draft.diet || 'Veg')
  return <main className="profile-page"><div className="profile-container"><button type="button" className="back-button" onClick={onBack}>← Back to Chat</button><div className="profile-title"><div><h1>Profile & Preferences</h1><p>Manage your account and food preferences.</p></div></div>
    <form className="profile-form" onSubmit={save}>
      <section><h2>Account</h2><div className="form-grid"><label>Full Name<input value={draft.name || ''} onChange={e => setDraft({...draft,name:e.target.value})} /></label><label>Email<input type="email" value={draft.email || ''} onChange={e => setDraft({...draft,email:e.target.value})} /></label><label>City / Delivery Location<select value={draft.city || 'Bengaluru'} onChange={e => setDraft({...draft,city:e.target.value})}>{cities.map(c => <option key={c}>{c}</option>)}</select></label></div></section>
      <section><h2>Food preferences</h2><div className="form-grid"><label>Dietary Preference<select value={dietValue} onChange={e => setDraft({...draft,diet:e.target.value === 'Veg' ? 'veg' : e.target.value === 'Non-Veg' ? 'nonveg' : e.target.value === 'Eggetarian' ? 'eggetarian' : e.target.value})}>{profileDiets.map(d => <option key={d}>{d}</option>)}</select></label><label>Spice Level<select value={draft.spice_level || 'Medium'} onChange={e => setDraft({...draft,spice_level:e.target.value})}>{['Mild','Medium','Spicy'].map(v => <option key={v}>{v}</option>)}</select></label><label>Default Budget per Meal (₹)<input type="number" min="0" value={draft.budget ?? ''} onChange={e => setDraft({...draft,budget:+e.target.value})} /></label></div>
        <label className="allergy-label">Allergies / Ingredients to Avoid<div className="allergy-chips">{allergyOptions.map(v => <button type="button" className={(draft.allergens || []).includes(v) ? 'selected' : ''} key={v} onClick={() => toggleAllergy(v)}>{v}{(draft.allergens || []).includes(v) && <Check size={13} />}</button>)}</div><div className="custom-allergy"><input placeholder="Add custom ingredient" value={customAllergy} onChange={e => setCustomAllergy(e.target.value)} /><button type="button" onClick={() => { if (customAllergy.trim()) { setDraft(d => ({...d,allergens:[...(d.allergens || []),customAllergy.trim()].filter((v,i,a) => a.indexOf(v) === i)})); setCustomAllergy('') } }}>Add</button></div></label>
      </section>{error && <div className="error">{error}</div>}<button type="submit" className="save-button" disabled={saving}>{saving ? 'Saving…' : 'Save Changes'}</button>
    </form>
  </div></main>
}

function AuthModal({ mode, setMode, persistSession, close, error, setError }: any) {
  const [signupCity, setSignupCity] = useState('Bengaluru'); const [signupDiet, setSignupDiet] = useState('veg'); const [signupBudget, setSignupBudget] = useState(500); const [allergens, setAllergens] = useState<string[]>([]); const [address, setAddress] = useState(''); const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [name, setName] = useState('')
  const allergenOptions = [['peanut','Peanuts'],['dairy','Dairy'],['gluten','Gluten'],['soy','Soy'],['shellfish','Shellfish'],['egg','Egg'],['tree_nut','Tree nuts']]
  const submit = async (e: FormEvent) => { e.preventDefault(); setError(''); try { const body = mode === 'signup' ? await publicRequest('/api/auth/signup',{method:'POST',body:JSON.stringify({email,password,name,city:signupCity,diet:signupDiet,allergens,budget:signupBudget,address})}) : await publicRequest('/api/auth/login',{method:'POST',body:JSON.stringify({email,password})}); persistSession(body.token,body.user) } catch(e) { setError((e as Error).message) } }
  return <div className="auth-modal"><div className="auth-modal-head"><div className="auth-brand"><span className="brand-mark"><Sparkles size={18} /></span><b>Twiggy Genie</b></div><button type="button" className="close" aria-label="Close" onClick={close}><X size={18} /></button></div><h2>{mode === 'login' ? 'Log in' : 'Sign Up'}</h2><div className="tabs"><button type="button" className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>Log in</button><button type="button" className={mode === 'signup' ? 'active' : ''} onClick={() => setMode('signup')}>Sign up</button></div><form onSubmit={submit}>{mode === 'signup' && <input placeholder="Name" value={name} onChange={e=>setName(e.target.value)} required />}<input type="email" placeholder="Email" value={email} onChange={e=>setEmail(e.target.value)} required /><input type="password" placeholder="Password" value={password} onChange={e=>setPassword(e.target.value)} required />{mode === 'signup' && <><label className="field-label">City<select value={signupCity} onChange={e=>setSignupCity(e.target.value)}>{cities.map(c => <option key={c}>{c}</option>)}</select></label><label className="field-label">Diet<select value={signupDiet} onChange={e=>setSignupDiet(e.target.value)}>{diets.map(d => <option key={d}>{d}</option>)}</select></label><fieldset className="allergen-options"><legend>Allergens</legend>{allergenOptions.map(([value,label]) => <label key={value}><input type="checkbox" checked={allergens.includes(value)} onChange={e=>setAllergens(current=>e.target.checked?[...current,value]:current.filter(v=>v!==value))}/>{label}</label>)}</fieldset><label className="field-label">Default Budget (₹)<input type="number" min="0" value={signupBudget} onChange={e=>setSignupBudget(+e.target.value)} /></label><input placeholder="Delivery Address" value={address} onChange={e=>setAddress(e.target.value)} required /></>}<button className="primary" type="submit">{mode === 'login' ? 'Log in' : 'Sign up'}</button></form>{error && <div className="error">{error}</div>}</div>
}
