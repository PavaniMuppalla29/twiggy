import { FormEvent, useEffect, useRef, useState } from 'react'
import { Bot, ChevronDown, LogOut, Minus, Plus, ShoppingCart, Sparkles } from 'lucide-react'
import {
  API,
  authenticatedRequest,
  clearSession,
  getToken,
  publicRequest,
  saveSession,
} from './auth'

const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']
const diets = ['veg', 'jain', 'eggetarian', 'nonveg']

type Profile = {
  user_id?: string
  name?: string
  email?: string
  city?: string
  diet?: string
  allergens?: string[]
  budget?: number
}
type CartItem = { dish_id: string; name: string; price: number; quantity: number }
type Cart = { items?: CartItem[]; total?: number }
type Trace = { name: string; args?: unknown; result?: unknown; summary?: string }
type Turn = { id: number; role: 'user' | 'assistant'; text: string; trace: Trace[] }

function ToolTrace({ trace }: { trace: Trace[] }) {
  const [open, setOpen] = useState(false)
  if (!trace.length) return null
  return (
    <div className="trace">
      <button className="trace-pill" onClick={() => setOpen(!open)}>
        Tool-call trace ({trace.length}) <ChevronDown size={14} className={open ? 'rotated' : ''} />
      </button>
      {open && (
        <div className="trace-list">
          {trace.map((tool, i) => (
            <details key={`${tool.name}-${i}`}>
              <summary>{tool.name}</summary>
              <pre>Input: {JSON.stringify(tool.args ?? {}, null, 2)}{"\n"}Output: {JSON.stringify(tool.result ?? tool.summary ?? {}, null, 2)}</pre>
            </details>
          ))}
        </div>
      )}
    </div>
  )
}

export default function App() {
  const [token, setToken] = useState(getToken())
  const [profile, setProfile] = useState<Profile>(() => {
    try { return JSON.parse(localStorage.getItem('twiggy_profile') || '{}') } catch { return {} }
  })
  const [authOpen, setAuthOpen] = useState(!getToken())
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login')
  const [turns, setTurns] = useState<Turn[]>([])
  const [message, setMessage] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [cart, setCart] = useState<Cart>({})
  const [orders, setOrders] = useState<any[]>([])
  const [error, setError] = useState('')
  const [confirmationId, setConfirmationId] = useState('')
  const chatEnd = useRef<HTMLDivElement>(null)

  const persistSession = (nextToken: string, nextProfile: Profile) => {
    saveSession(nextToken, nextProfile)
    setToken(nextToken)
    setProfile(nextProfile)
    setAuthOpen(false)
  }

  const loadProfile = async (nextToken = token) => {
    if (!nextToken) return
    try {
      const body = await authenticatedRequest('/api/auth/me')
      setProfile(body.user || body)
      localStorage.setItem('twiggy_profile', JSON.stringify(body.user || body))
    } catch (e) {
      if ((e as Error).message.includes('401') || (e as Error).message.includes('bearer')) setAuthOpen(true)
    }
  }

  const refreshCart = async () => {
    if (!token) return
    try { setCart(await authenticatedRequest('/api/cart')) } catch { setCart({}) }
  }

  const refreshOrders = async () => {
    if (!token) return
    try { setOrders(await authenticatedRequest('/api/orders')) } catch { setOrders([]) }
  }

  useEffect(() => {
    const onExpired = () => {
      setToken('')
      setProfile({})
      setCart({})
      setOrders([])
      setAuthOpen(true)
    }
    window.addEventListener('twiggy-auth-expired', onExpired)
    return () => window.removeEventListener('twiggy-auth-expired', onExpired)
  }, [])

  useEffect(() => {
    if (token) {
      loadProfile(token)
      refreshCart()
      refreshOrders()
    }
  }, [token])
  useEffect(() => { refreshCart(); refreshOrders() }, [token])
  useEffect(() => {
    if (!token) return
    const timer = window.setInterval(refreshOrders, 5000)
    return () => window.clearInterval(timer)
  }, [token])
  useEffect(() => { chatEnd.current?.scrollIntoView({ behavior: 'smooth' }) }, [turns])

  const sendMessage = async (text: string) => {
    const activeToken = getToken()
    if (!text.trim() || !activeToken || streaming) return
    setStreaming(true)
    setError('')
    const userTurn: Turn = { id: Date.now(), role: 'user', text, trace: [] }
    const assistantTurn: Turn = { id: Date.now() + 1, role: 'assistant', text: '', trace: [] }
    setTurns(prev => [...prev, userTurn, assistantTurn])
    setMessage('')

    try {
      const history = turns.slice(-12).map(t => ({ role: t.role === 'assistant' ? 'assistant' : 'user', content: t.text }))
      const response = await fetch(`${API}/api/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${activeToken}` },
        body: JSON.stringify({ message: text, history }),
      })
      if (response.status === 401) {
        clearSession()
        setAuthOpen(true)
        throw new Error('Missing bearer token')
      }
      if (!response.ok || !response.body) throw new Error(`Chat failed (${response.status})`)
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let activeTools: Trace[] = []
      let assistantText = ''
      const consume = (payload: string) => {
        payload.split('\n\n').filter(Boolean).forEach(block => {
          const line = block.split('\n').find(l => l.startsWith('data: '))
          if (!line) return
          const envelope = JSON.parse(line.slice(6))
          const event = envelope.event
          const data = envelope.data
          if (event === 'token') {
            assistantText += data
            setTurns(prev => prev.map(t => t.id === assistantTurn.id ? { ...t, text: assistantText } : t))
          } else if (event === 'tool_call') {
            activeTools.push({ name: data.name, args: data.args })
            setTurns(prev => prev.map(t => t.id === assistantTurn.id ? { ...t, trace: [...activeTools] } : t))
            refreshCart()
          } else if (event === 'tool_result') {
            const index = [...activeTools].reverse().findIndex(t => t.name === data.name)
            const actual = index >= 0 ? activeTools.length - 1 - index : -1
            if (actual >= 0) activeTools[actual] = { ...activeTools[actual], result: data.result, summary: data.summary }
            if (data.name === 'preview_order' && data.result?.confirmation_id) setConfirmationId(data.result.confirmation_id)
            setTurns(prev => prev.map(t => t.id === assistantTurn.id ? { ...t, trace: [...activeTools] } : t))
            refreshCart()
          } else if (event === 'cart_updated') {
            refreshCart()
          } else if (event === 'done') {
            refreshCart()
            refreshOrders()
          }
        })
      }
      while (true) {
        const { done, value } = await reader.read()
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done })
        const complete = buffer.lastIndexOf('\n\n')
        if (complete >= 0) {
          consume(buffer.slice(0, complete + 2))
          buffer = buffer.slice(complete + 2)
        }
        if (done) break
      }
      if (buffer) consume(buffer)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setStreaming(false)
      refreshCart()
      refreshOrders()
    }
  }

  const updateCart = async (item: CartItem, quantity: number) => {
    try {
      await authenticatedRequest('/api/cart/items', { method: 'POST', body: JSON.stringify({ dish_id: item.dish_id, quantity }) })
      await refreshCart()
    } catch (e) { setError((e as Error).message) }
  }

  const cancelOrder = async (id: string) => {
    try {
      await authenticatedRequest(`/api/orders/${id}/cancel`, { method: 'POST', body: '{}' })
      await refreshOrders()
    } catch (e) { setError((e as Error).message) }
  }

  const total = cart.total ?? cart.items?.reduce((sum, item) => sum + item.price * item.quantity, 0) ?? 0
  const budget = profile.budget ?? 0
  const canCancel = (status: string) => !['OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'].includes(status)

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand"><span className="brand-mark"><Sparkles size={18} /></span><b>Twiggy</b><span>Genie</span></div>
        <div className="badges">
          {profile.name && <span className="user-name">{profile.name}</span>}
          {profile.city && <span>{profile.city}</span>}
          {profile.diet && <span className="diet-badge">{profile.diet}</span>}
          {profile.allergens?.map(allergen => <span className="allergen-pill" key={allergen}>{allergen}</span>)}
          {profile.budget != null && <span>Budget ₹{profile.budget}</span>}
        </div>
        {token && <button className="logout-button" onClick={() => {
          clearSession()
          setToken('')
          setProfile({})
          setCart({})
          setOrders([])
          setAuthOpen(true)
        }}><LogOut size={16} /> Logout</button>}
      </header>

      <main className="workspace">
        <aside className="left-panel">
          <div className="panel-heading"><Bot size={19} /><div><b>Genie</b><small>{streaming ? 'Thinking…' : 'Ready to help'}</small></div></div>
          <p className="eyebrow">QUICK PROMPTS</p>
          {['Order something spicy under ₹300, no peanuts', 'Find vegetarian dinner nearby', 'Show me the current cart'].map(prompt =>
            <button className="prompt" key={prompt} onClick={() => sendMessage(prompt)}>{prompt}</button>)}
        </aside>

        <section className="chat-panel">
          <div className="chat-scroll">
            {!turns.length && (
              <div className="empty-chat"><div className="genie-orb"><Sparkles /></div><h1>What sounds good?</h1><p>Tell Genie a craving, budget, or dietary need.</p></div>
            )}
            {turns.map(turn => (
              <div className={`turn ${turn.role}`} key={turn.id}>
                {turn.role === 'assistant' && <div className="avatar"><Bot size={16} /></div>}
                <div className="bubble">
                  {turn.text || (streaming ? '…' : '')}
                  {turn.role === 'assistant' && <ToolTrace trace={turn.trace} />}
                </div>
              </div>
            ))}
            <div ref={chatEnd} />
          </div>
          {confirmationId && <button className="confirm-button" onClick={() => sendMessage('yes, confirm and place it')}>Confirm &amp; Place Order</button>}
          {error && <div className="error">{error}</div>}
          <form className="composer" onSubmit={e => { e.preventDefault(); sendMessage(message) }}>
            <input value={message} onChange={e => setMessage(e.target.value)} placeholder="Ask Genie..." disabled={!token || streaming} />
            <button disabled={!token || streaming || !message.trim()}>Send</button>
          </form>
        </section>

        <aside className="right-panel">
          <section className="cart-section">
            <div className="section-title"><h2><ShoppingCart size={18} /> Live cart</h2><b>{cart.items?.length || 0} items</b></div>
            {!cart.items?.length ? <div className="muted-empty">Your cart is ready for something delicious.</div> :
              cart.items.map(item => (
                <div className="cart-item" key={item.dish_id}>
                  <div className="cart-item-main"><b>{item.name}</b><span>₹{item.price}</span></div>
                  <div className="quantity">
                    <button onClick={() => updateCart(item, item.quantity - 1)}><Minus size={13} /></button>
                    <span>{item.quantity}</span>
                    <button onClick={() => updateCart(item, item.quantity + 1)}><Plus size={13} /></button>
                  </div>
                </div>
              ))}
            <div className="totals">
              <div><span>Total</span><b>₹{total}</b></div>
              <div className="budget-row"><span>Budget {budget ? `₹${budget}` : '—'}</span><span>{budget ? `${Math.round(total / budget * 100)}%` : ''}</span></div>
              <div className="budget-track"><i style={{ width: `${Math.min(100, budget ? total / budget * 100 : 0)}%` }} /></div>
              {total > 2000 && <div className="high-value">High-value order · above ₹2,000</div>}
            </div>
          </section>
          <section className="orders-section">
            <div className="section-title"><h2>Orders</h2><button onClick={refreshOrders}>Refresh</button></div>
            {!orders.length ? <p className="muted-empty">No orders yet.</p> : orders.map(order => (
              <div className="order-card" key={order.order_id}>
                <div><b>{order.order_id}</b><span>₹{order.total}</span></div>
                <ol className="status">
                  {['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'].map((status, i) => (
                    <li className={i <= ['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'].indexOf(order.status) ? 'active' : ''} key={status} title={status}>{status === 'OUT_FOR_DELIVERY' ? 'Delivery' : status.charAt(0)}</li>
                  ))}
                </ol>
                <div className="order-footer"><b>{order.status}</b>{canCancel(order.status) && <button onClick={() => cancelOrder(order.order_id)}>Cancel</button>}</div>
              </div>
            ))}
          </section>
        </aside>
      </main>

      {authOpen && (
        <div className="drawer-backdrop">
          <AuthModal mode={authMode} setMode={setAuthMode} persistSession={persistSession} error={error} setError={setError} />
        </div>
      )}
    </div>
  )
}

function AuthModal({ mode, setMode, persistSession, error, setError }: any) {
  const [signupCity, setSignupCity] = useState('Bengaluru')
  const [signupDiet, setSignupDiet] = useState('veg')
  const [signupBudget, setSignupBudget] = useState(500)
  const [allergens, setAllergens] = useState<string[]>([])
  const [address, setAddress] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const allergenOptions = [
    ['peanut', 'Peanuts'], ['dairy', 'Dairy'], ['gluten', 'Gluten'], ['soy', 'Soy'],
    ['shellfish', 'Shellfish'], ['egg', 'Egg'], ['tree_nut', 'Tree nuts'],
  ]

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      const body = mode === 'signup'
        ? await publicRequest('/api/auth/signup', { method: 'POST', body: JSON.stringify({
            email, password, name, city: signupCity, diet: signupDiet, allergens,
            budget: signupBudget, address,
          }) })
        : await publicRequest('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) })
      persistSession(body.token, body.user)
    } catch (e) { setError((e as Error).message) }
  }
  return (
    <div className="auth-modal" onMouseDown={e => e.stopPropagation()}>
      <div className="auth-brand"><span className="brand-mark"><Sparkles size={18} /></span><b>Twiggy Genie</b></div>
      <h2>{mode === 'login' ? 'Login' : 'Sign Up'}</h2>
      <div className="tabs"><button type="button" className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>Login</button><button type="button" className={mode === 'signup' ? 'active' : ''} onClick={() => setMode('signup')}>Sign up</button></div>
      <form onSubmit={submit}>
        {mode === 'signup' && <input placeholder="Name" value={name} onChange={e => setName(e.target.value)} required />}
        <input type="email" placeholder="Email" value={email} onChange={e => setEmail(e.target.value)} required />
        <input type="password" placeholder="Password" value={password} onChange={e => setPassword(e.target.value)} required />
        {mode === 'signup' && <>
          <label className="field-label">City<select value={signupCity} onChange={e => setSignupCity(e.target.value)}>{cities.map(c => <option key={c}>{c}</option>)}</select></label>
          <label className="field-label">Diet<select value={signupDiet} onChange={e => setSignupDiet(e.target.value)}>{diets.map(d => <option key={d}>{d}</option>)}</select></label>
          <fieldset className="allergen-options"><legend>Allergens</legend>{allergenOptions.map(([value, label]) =>
            <label key={value}><input type="checkbox" checked={allergens.includes(value)} onChange={e => setAllergens(current => e.target.checked ? [...current, value] : current.filter(v => v !== value))} />{label}</label>)}</fieldset>
          <label className="field-label">Default Budget (₹)<input type="number" min="0" value={signupBudget} onChange={e => setSignupBudget(+e.target.value)} /></label>
          <input placeholder="Delivery Address" value={address} onChange={e => setAddress(e.target.value)} required />
        </>}
        <button className="primary" type="submit">{mode === 'login' ? 'Login' : 'Sign up'}</button>
      </form>
      {error && <div className="error">{error}</div>}
    </div>
  )
}
