import { useRef, useState } from 'react';
import { api, fromMinor, money, toMinor } from '../lib/api.js';
import { Badge, Card, Empty, Field, PageHeader, StatusBadge, useAction, useLoader, useNotify } from '../lib/ui.jsx';
import { ReceiptPaper } from './ReceiptPaper.jsx';

/**
 * Cash register. Flow: scan/add items → create order → take cash or card payment → receipt.
 * Idempotency keys are derived from the cart/order, so a retried click can never create a
 * second order or a second payment.
 */
export default function CheckoutPage() {
  const notify = useNotify();
  const catalog = useLoader(() => api('/sales/products').then((data) => data.items));
  const [cart, setCartState] = useState(null);
  // Cart operations run one at a time against the latest cart, so fast scanning
  // never loses an item or opens a second cart.
  const cartRef = useRef(null);
  const queue = useRef(Promise.resolve());
  const setCart = (next) => { cartRef.current = next; setCartState(next); };
  const enqueue = (operation) => {
    const result = queue.current.then(operation, operation);
    queue.current = result.catch(() => undefined);
    return result;
  };
  const [order, setOrder] = useState(null);
  const [payment, setPayment] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [change, setChange] = useState(null);
  const [method, setMethod] = useState('cash');
  const [cash, setCash] = useState('');
  const [cardAttempt, setCardAttempt] = useState(1);
  // The card request failed without an answer, so the card may or may not have been charged.
  const [cardUnclear, setCardUnclear] = useState(false);
  const [ean, setEan] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [customerId, setCustomerId] = useState('walk-in');
  const [run, busy] = useAction();
  const scanRef = useRef(null);
  const locked = Boolean(order);

  async function ensureCart() {
    const cart = cartRef.current;
    if (cart && cart.status === 'open') return cart;
    const created = await api('/sales/carts', { method: 'POST', body: {} });
    setCart(created.cart);
    return created.cart;
  }

  async function addItem(itemEan, itemQuantity = 1, fromScan = false) {
    const result = await enqueue(() => run(async () => {
      const current = await ensureCart();
      return api(`/sales/carts/${current.id}/items`, { method: 'POST', body: { ean: itemEan, quantity: Number(itemQuantity) } });
    }));
    if (result?.cart) {
      setCart(result.cart);
      // Clear only what was added: the cashier may already be scanning the next code.
      if (fromScan) {
        setEan((current) => (current === itemEan ? '' : current));
        setQuantity(1);
      }
    }
    scanRef.current?.focus();
  }

  async function setLineQuantity(line, next) {
    const result = await enqueue(() => run(() => api(`/sales/carts/${cartRef.current.id}/items/${line.ean}`, { method: 'PUT', body: { quantity: next } })));
    if (result?.cart) setCart(result.cart);
  }

  async function removeLine(line) {
    const result = await enqueue(() => run(() => api(`/sales/carts/${cartRef.current.id}/items/${line.ean}`, { method: 'DELETE' })));
    if (result?.cart) setCart(result.cart);
  }

  async function createOrder() {
    const result = await enqueue(() => run(async () => {
      try {
        return await api('/sales/orders', {
          method: 'POST',
          idempotencyKey: `checkout-${cart.id}`,
          body: { cartId: cart.id, customerId: customerId.trim() || 'walk-in' },
        });
      } catch (error) {
        if (error.code !== 'PRICE_CHANGED') throw error;
        // Show the new prices; the cashier confirms them by pressing Pay again.
        const refreshed = await api(`/sales/carts/${cart.id}/refresh-prices`, { method: 'POST' });
        setCart(refreshed.cart);
        notify('Prices have changed. Check the new total, then press Pay again.', 'warning');
        return {};
      }
    }));
    if (result?.order) {
      setOrder(result.order);
      setCash(fromMinor(result.order.totalMinor));
    }
  }

  function finish(result) {
    setReceipt(result.receipt);
    setOrder((current) => ({ ...current, status: result.orderStatus ?? 'completed' }));
    notify(`Sale complete · receipt ${result.receipt.receiptNumber}`, 'success');
  }

  async function payCash(event) {
    event.preventDefault();
    const amountReceivedMinor = toMinor(cash);
    const result = await run(() => api(`/sales/orders/${order.id}/payments/cash/confirm`, {
      method: 'POST',
      idempotencyKey: `cash-${order.id}-${amountReceivedMinor}`,
      body: { amountReceivedMinor },
    }));
    if (result?.receipt) {
      setPayment(result.payment);
      setChange(result.payment?.changeMinor ?? 0);
      finish(result);
    }
  }

  async function startCard() {
    const result = await run(async () => {
      try {
        return await api(`/sales/orders/${order.id}/payments/card`, {
          method: 'POST',
          idempotencyKey: `card-${order.id}-${cardAttempt}`,
        });
      } catch (error) {
        if (!error.status || error.status >= 500) setCardUnclear(true);
        throw error;
      }
    });
    if (result?.payment) {
      setCardUnclear(false);
      setPayment(result.payment);
      if (result.payment.status === 'succeeded') {
        const receiptData = await run(() => api(`/sales/orders/${order.id}/receipt`));
        if (receiptData?.receipt) finish({ receipt: receiptData.receipt });
      }
    }
  }

  async function giveUpCard() {
    const result = await run(() => api(`/sales/orders/${order.id}/payments/card/cancel`, { method: 'POST' }), 'Card payment cancelled');
    if (!result) return;
    setCardUnclear(false);
    setCardAttempt((attempt) => attempt + 1);
  }

  async function settleCard(status) {
    const result = await run(() => api(`/sales/dev/card-payments/${payment.id}/outcome`, { method: 'POST', body: { status } }));
    if (!result?.payment) return;
    setPayment(result.payment);
    if (result.receipt) finish({ receipt: result.receipt });
    else {
      notify(`Card payment ${status}. Try again or take cash.`, 'warning');
      setCardAttempt((attempt) => attempt + 1);
    }
  }

  async function cancelOrder() {
    const result = await run(() => api(`/sales/orders/${order.id}/cancel`, { method: 'POST' }), 'Order cancelled');
    if (result?.order) newSale();
  }

  function newSale() {
    setCart(null);
    setOrder(null);
    setPayment(null);
    setReceipt(null);
    setChange(null);
    setCash('');
    setCardAttempt(1);
    setCardUnclear(false);
    setCustomerId('walk-in');
    void catalog.reload();
    setTimeout(() => scanRef.current?.focus(), 0);
  }

  const lines = cart?.items ?? [];
  const currency = order?.currency ?? cart?.currency ?? 'EUR';
  const total = order?.totalMinor ?? cart?.totalMinor ?? 0;
  const cardPending = payment?.method === 'card' && (payment.status === 'pending' || payment.status === 'processing');
  const quickCash = [...new Set([total, Math.ceil(total / 500) * 500, Math.ceil(total / 1000) * 1000, Math.ceil(total / 2000) * 2000, Math.ceil(total / 5000) * 5000])].filter((value) => value >= total).slice(0, 5);

  return (
    <>
      <PageHeader eyebrow="Sales" title="Checkout">
        <button type="button" onClick={newSale} disabled={busy}>New sale</button>
      </PageHeader>

      <div className="pos">
        <div className="stack">
          <Card title="Scan or enter EAN">
            <form className="scan-bar" onSubmit={(event) => { event.preventDefault(); if (ean.trim()) void addItem(ean.trim(), quantity, true); }}>
              <input ref={scanRef} value={ean} onChange={(event) => setEan(event.target.value.replace(/\s/g, ''))} placeholder="EAN code — press Enter to add" inputMode="numeric" autoFocus disabled={locked} aria-label="EAN code" />
              <input className="qty" type="number" min="1" max="999" value={quantity} onChange={(event) => setQuantity(event.target.value)} disabled={locked} aria-label="Quantity" />
              <button className="primary" disabled={locked || !ean.trim()}>Add</button>
            </form>
          </Card>

          <Card title="Products" actions={<button type="button" className="small ghost" onClick={catalog.reload}>Refresh</button>}>
            {catalog.data?.length
              ? (
                <div className="product-grid">
                  {catalog.data.map((product) => (
                    <button type="button" key={product.ean} className="product-tile" onClick={() => addItem(product.ean)} disabled={locked}>
                      <strong>{product.name}</strong>
                      <code>{product.ean}</code>
                      <span className="price">{money(product.unitPriceMinor, product.currency)}</span>
                    </button>
                  ))}
                </div>
              )
              : <Empty>{catalog.loading ? 'Loading catalog…' : 'The sales catalog is empty. Create products in Inventory.'}</Empty>}
          </Card>
        </div>

        <div className="cart stack">
          <Card title="Current sale" actions={cart && <span className="faint">{order ? `Order ${order.id.slice(0, 8)}` : `Cart ${cart.id.slice(0, 8)}`} · <StatusBadge status={order?.status ?? cart.status} /></span>}>
            {lines.length === 0 && <Empty>Scan a product to start a sale.</Empty>}
            {lines.map((line) => (
              <div className="cart-line" key={line.ean}>
                <div><strong>{line.productName}</strong><small>{money(line.unitPriceMinor, currency)} · {line.ean}</small></div>
                <div className="qty-control">
                  <button type="button" onClick={() => setLineQuantity(line, line.quantity - 1)} disabled={busy || locked || line.quantity <= 1} aria-label="Decrease">−</button>
                  <span>{line.quantity}</span>
                  <button type="button" onClick={() => setLineQuantity(line, line.quantity + 1)} disabled={busy || locked} aria-label="Increase">+</button>
                </div>
                <strong className="nowrap">{money(line.lineTotalMinor, currency)}</strong>
                <button type="button" className="icon-button" onClick={() => removeLine(line)} disabled={busy || locked} aria-label={`Remove ${line.productName}`}>×</button>
              </div>
            ))}
            <div className="total-row"><span>Total</span><strong>{money(total, currency)}</strong></div>
            {!order && (
              <>
                <Field label="Customer ID"><input value={customerId} onChange={(event) => setCustomerId(event.target.value)} /></Field>
                <div className="form-actions">
                  <button type="button" className="primary large" style={{ width: '100%' }} onClick={createOrder} disabled={busy || lines.length === 0}>Pay {money(total, currency)}</button>
                </div>
              </>
            )}
          </Card>

          {order && !receipt && (
            <Card title={`Payment · order ${order.id.slice(0, 8)}`} actions={<><StatusBadge status={order.status} /><button type="button" className="small danger" onClick={cancelOrder} disabled={busy || cardPending || cardUnclear}>Cancel order</button></>}>
              <div className="stack">
                <div className="pay-methods">
                  <button type="button" aria-pressed={method === 'cash'} onClick={() => setMethod('cash')} disabled={cardPending || cardUnclear}>Cash</button>
                  <button type="button" aria-pressed={method === 'card'} onClick={() => setMethod('card')} disabled={cardPending}>Card</button>
                </div>
                {method === 'cash' && (
                  <form onSubmit={payCash} className="stack">
                    <Field label={`Cash received (${currency})`}>
                      <input type="number" min={fromMinor(order.totalMinor)} step="0.01" value={cash} onChange={(event) => setCash(event.target.value)} required />
                    </Field>
                    <div className="quick-cash">
                      {quickCash.map((value) => <button type="button" className="small" key={value} onClick={() => setCash(fromMinor(value))}>{money(value, currency)}</button>)}
                    </div>
                    {Number(cash) * 100 >= order.totalMinor && <p>Change due: <strong>{money(toMinor(cash) - order.totalMinor, currency)}</strong></p>}
                    <button className="primary large" disabled={busy}>Confirm cash received</button>
                  </form>
                )}
                {method === 'card' && (
                  <div className="stack">
                    {!cardPending && <button type="button" className="primary large" onClick={startCard} disabled={busy}>Send {money(order.totalMinor, currency)} to card terminal</button>}
                    {cardUnclear && (
                      <div className="notice danger stack">
                        <p>The card terminal did not confirm the payment. Send it again, or check that the card was not charged and cancel it.</p>
                        <button type="button" className="danger" onClick={giveUpCard} disabled={busy}>Card was not charged: cancel</button>
                      </div>
                    )}
                    {payment?.method === 'card' && (
                      <div className={`notice ${payment.status === 'failed' || payment.status === 'cancelled' ? 'danger' : ''}`}>
                        Card payment <strong>{payment.status}</strong> · provider ref <code>{payment.providerReference}</code>
                      </div>
                    )}
                    {cardPending && (
                      <div className="stack">
                        <p className="faint">Development card terminal: choose the provider's answer.</p>
                        <div className="row">
                          <button type="button" className="primary" onClick={() => settleCard('succeeded')} disabled={busy}>Approve</button>
                          <button type="button" className="danger" onClick={() => settleCard('failed')} disabled={busy}>Decline</button>
                          <button type="button" onClick={() => settleCard('cancelled')} disabled={busy}>Customer cancels</button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Card>
          )}

          {receipt && (
            <Card title="Receipt" actions={<><Badge tone="success">Paid · {receipt.paymentMethod}</Badge><button type="button" className="small" onClick={() => window.print()}>Print</button></>}>
              <div className="stack">
                {change !== null && change > 0 && <div className="change-due">Change due {money(change, receipt.currency)}</div>}
                <ReceiptPaper receipt={receipt} />
                <button type="button" className="primary large" onClick={newSale}>Next customer</button>
              </div>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
