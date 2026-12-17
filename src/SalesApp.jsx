import { useMemo, useState } from 'react';
import { notifySessionExpired } from './auth/session-events.js';

const products = [
  { ean: '4006381333931', name: 'Organic coffee beans 250 g' },
  { ean: '5901234123457', name: 'Wholegrain bread' },
  { ean: '96385074', name: 'Sparkling water 500 ml' },
];

const money = (minor, currency = 'EUR') => new Intl.NumberFormat('fi-FI', { style: 'currency', currency }).format(minor / 100);

async function api(path, options = {}) {
  const response = await fetch(`/api/sales${path}`, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  if (response.status === 401) notifySessionExpired();
  if (!response.ok) throw new Error(body.error?.message ?? `Request failed (${response.status})`);
  return body.data;
}

function SalesApp() {
  const [cart, setCart] = useState(null);
  const [order, setOrder] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [cashChangeMinor, setCashChangeMinor] = useState(null);
  const [customerId, setCustomerId] = useState('walk-in-customer');
  const [ean, setEan] = useState(products[0].ean);
  const [quantity, setQuantity] = useState(1);
  const [cash, setCash] = useState('');
  const [message, setMessage] = useState('Ready to start a sale.');
  const [busy, setBusy] = useState(false);
  const total = useMemo(() => cart?.totalMinor ?? 0, [cart]);

  async function run(action) {
    setBusy(true);
    setMessage('Working…');
    try {
      const result = await action();
      setMessage('Ready.');
      return result;
    } catch (error) {
      setMessage(error.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function createCart() {
    const result = await run(() => api('/carts', { method: 'POST', body: '{}' }));
    if (result?.cart) {
      setCart(result.cart);
      setOrder(null);
      setReceipt(null);
      setCashChangeMinor(null);
    }
  }

  async function addItem(event) {
    event.preventDefault();
    if (!cart) return;
    const result = await run(() => api(`/carts/${encodeURIComponent(cart.id)}/items`, {
      method: 'POST', body: JSON.stringify({ ean, quantity: Number(quantity) }),
    }));
    if (result?.cart) setCart(result.cart);
  }

  async function updateQuantity(item, nextQuantity) {
    if (!cart) return;
    const result = await run(() => api(`/carts/${encodeURIComponent(cart.id)}/items/${encodeURIComponent(item.ean)}`, {
      method: 'PUT', body: JSON.stringify({ quantity: Number(nextQuantity) }),
    }));
    if (result?.cart) setCart(result.cart);
  }

  async function removeItem(item) {
    if (!cart) return;
    const result = await run(() => api(`/carts/${encodeURIComponent(cart.id)}/items/${encodeURIComponent(item.ean)}`, { method: 'DELETE' }));
    if (result?.cart) setCart(result.cart);
  }

  async function checkout() {
    if (!cart) return;
    const result = await run(() => api('/orders', {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ cartId: cart.id, customerId: customerId.trim() }),
    }));
    if (result?.order) setOrder(result.order);
  }

  async function payCash(event) {
    event.preventDefault();
    if (!order) return;
    const result = await run(() => api(`/orders/${encodeURIComponent(order.id)}/payments/cash/confirm`, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ amountReceivedMinor: Math.round(Number(cash) * 100) }),
    }));
    if (result?.receipt) {
      setReceipt(result.receipt);
      setCashChangeMinor(result.payment?.changeMinor ?? 0);
      setOrder({ ...order, status: result.orderStatus });
    }
  }

  return (
    <main className="page">
      <header className="topbar">
        <div><p className="eyebrow">BEAN COUNTER / SALES MODULE</p><h1>Point of sale</h1></div>
      </header>

      <div className="notice" role="status">{message}</div>

      <div className="layout">
        <section className="panel catalog">
          <div className="section-heading"><div><p className="eyebrow">01 / CATALOG</p><h2>Add an item</h2></div></div>
          <form onSubmit={addItem} className="add-form">
            <label>Product EAN
              <input value={ean} onChange={(event) => setEan(event.target.value)} placeholder="Scan or enter EAN" required />
            </label>
            <label>Quantity
              <input type="number" min="1" max="999" step="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} required />
            </label>
            <button disabled={busy || !cart}>Add to cart</button>
          </form>
          <p className="hint">Sample products</p>
          <div className="product-list">
            {products.map((product) => (
              <button className="product-option" key={product.ean} onClick={() => setEan(product.ean)}>
                <span>{product.name}</span><code>{product.ean}</code>
              </button>
            ))}
          </div>
        </section>

        <section className="panel cart-panel">
          <div className="section-heading"><div><p className="eyebrow">02 / CART</p><h2>Current sale</h2></div><button className="text-button" onClick={createCart} disabled={busy}>New cart</button></div>
          <p className="cart-id">{cart ? `Cart ${cart.id.slice(0, 8)} · ${cart.status}` : 'No cart yet'}</p>
          {cart?.items.length ? <div className="cart-items">
            {cart.items.map((item) => <div className="cart-item" key={item.ean}>
              <div><strong>{item.productName}</strong><small>{money(item.unitPriceMinor)} each</small></div>
              <div className="quantity-control" aria-label={`Quantity for ${item.productName}`}>
                <button type="button" onClick={() => updateQuantity(item, item.quantity - 1)} disabled={busy || Boolean(order) || item.quantity <= 1} aria-label={`Decrease ${item.productName} quantity`}>−</button>
                <span>Qty: {item.quantity}</span>
                <button type="button" onClick={() => updateQuantity(item, item.quantity + 1)} disabled={busy || Boolean(order) || item.quantity >= 999} aria-label={`Increase ${item.productName} quantity`}>+</button>
              </div>
              <strong>{money(item.lineTotalMinor)}</strong>
              <button className="remove" onClick={() => removeItem(item)} disabled={busy || Boolean(order)} aria-label={`Remove ${item.productName}`}>×</button>
            </div>)}
          </div> : <div className="empty">Add a product to get started.</div>}
          <div className="total"><span>Total</span><strong>{money(total, cart?.currency || 'EUR')}</strong></div>
          <label className="customer">Customer ID
            <input value={customerId} onChange={(event) => setCustomerId(event.target.value)} disabled={Boolean(order)} />
          </label>
          <button className="checkout" onClick={checkout} disabled={busy || !cart?.items.length || Boolean(order)}>Create order</button>
        </section>
      </div>

      {order && <section className="panel payment-panel">
        <div className="section-heading"><div><p className="eyebrow">03 / PAYMENT</p><h2>Order {order.id.slice(0, 8)}</h2></div><span className="status">{order.status.replace('_', ' ')}</span></div>
        {/* TODO(S-20): Add the POS card-payment flow and provider outcome handling; never collect raw card details here. */}
        <form className="payment-form" onSubmit={payCash}>
          <label>Cash received ({order.currency})
            <input type="number" min={order.totalMinor / 100} step="0.01" value={cash} onChange={(event) => setCash(event.target.value)} placeholder={(order.totalMinor / 100).toFixed(2)} required disabled={Boolean(receipt)} />
          </label>
          <button disabled={busy || Boolean(receipt)}>Confirm cash payment · {money(order.totalMinor, order.currency)}</button>
        </form>
      </section>}

      {receipt && <section className="panel receipt">
        <p className="eyebrow">04 / RECEIPT</p><h2>Sale complete</h2>
        <div className="receipt-row"><span>Receipt</span><strong>{receipt.receiptNumber}</strong></div>
        <div className="receipt-row"><span>Payment</span><strong>{receipt.paymentMethod}</strong></div>
        {cashChangeMinor !== null && <div className="receipt-row"><span>Change due</span><strong>{money(cashChangeMinor, receipt.currency)}</strong></div>}
        {receipt.items.map((item) => <div className="receipt-row" key={item.productEan}><span>{item.quantity} × {item.productName}</span><strong>{money(item.lineTotalMinor, receipt.currency)}</strong></div>)}
        <div className="receipt-row receipt-total"><span>Total</span><strong>{money(receipt.totalMinor, receipt.currency)}</strong></div>
      </section>}
    </main>
  );
}

export default SalesApp;
