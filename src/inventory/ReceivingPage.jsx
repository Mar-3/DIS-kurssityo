import { useRef, useState } from 'react';
import { api, hasPermission, money, newKey } from '../lib/api.js';
import { Badge, Card, Empty, Field, PageHeader, StatusBadge, useAction, useLoader, useNotify } from '../lib/ui.jsx';

/**
 * Receive goods by scanning EANs. One idempotency key belongs to the whole draft, so
 * submitting the same delivery twice (double click, timeout and retry) books stock once.
 */
export default function ReceivingPage({ user }) {
  const notify = useNotify();
  const canOrders = hasPermission(user, 'inventory.orders.manage');
  const orders = useLoader(() => (canOrders
    ? api('/inventory/supply-orders').then((data) => data.items.filter((order) => order.status === 'submitted' || order.status === 'partially_received'))
    : Promise.resolve([])));
  const suppliers = useLoader(() => (hasPermission(user, 'inventory.suppliers.manage') ? api('/inventory/suppliers').then((data) => data.items.filter((s) => s.active)) : Promise.resolve([])));
  const [mode, setMode] = useState(canOrders ? 'order' : 'supplier');
  const [orderId, setOrderId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [lines, setLines] = useState([]);
  const [ean, setEan] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [draftKey, setDraftKey] = useState(newKey);
  const [result, setResult] = useState(null);
  const [run, busy] = useAction();
  const scanRef = useRef(null);
  const order = (orders.data ?? []).find(({ id }) => id === orderId);

  async function scan(event) {
    event.preventDefault();
    const code = ean.trim();
    if (!code) return;
    const found = await run(() => api(`/inventory/products/by-ean/${code}`));
    if (!found?.product) return;
    const qty = Number(quantity) || 1;
    setLines((current) => {
      const existing = current.find((line) => line.ean === found.product.ean);
      return existing
        ? current.map((line) => (line === existing ? { ...line, quantity: line.quantity + qty } : line))
        : [...current, { ean: found.product.ean, name: found.product.name, quantity: qty }];
    });
    setEan('');
    setQuantity(1);
    scanRef.current?.focus();
  }

  function fillRemaining() {
    if (!order) return;
    setLines(order.items
      .filter((item) => item.receivedQuantity < item.orderedQuantity)
      .map((item) => ({ ean: null, productId: item.productId, name: item.productNameSnapshot, quantity: item.orderedQuantity - item.receivedQuantity, supplyOrderItemId: item.id })));
  }

  async function submit() {
    // Lines filled from an order carry the product ID; resolve their EANs first.
    const resolved = await run(() => Promise.all(lines.map(async (line) => {
      if (line.ean) return line;
      const product = await api(`/inventory/products/${line.productId}`);
      return { ...line, ean: product.product.ean };
    })));
    if (!resolved) return;
    const body = {
      ...(mode === 'order' ? { supplyOrderId: orderId } : { supplierId }),
      ...(reference ? { supplierDeliveryReference: reference } : {}),
      ...(note ? { note } : {}),
      items: resolved.map((line) => ({ ean: line.ean, quantity: line.quantity, ...(line.supplyOrderItemId ? { supplyOrderItemId: line.supplyOrderItemId } : {}) })),
    };
    const data = await run(() => api('/inventory/deliveries/receipts', { method: 'POST', idempotencyKey: draftKey, body }));
    if (data?.receipt) {
      setResult(data);
      notify(data.replayed ? 'Already received — the original receipt was returned (idempotent replay).' : `Received ${data.receipt.items.reduce((sum, item) => sum + item.quantity, 0)} units`, data.replayed ? 'warning' : 'success');
      void orders.reload();
    }
  }

  function reset() {
    setLines([]);
    setReference('');
    setNote('');
    setResult(null);
    setDraftKey(newKey());
    setTimeout(() => scanRef.current?.focus(), 0);
  }

  const canSubmit = lines.length > 0 && (mode === 'order' ? Boolean(orderId) : Boolean(supplierId)) && !result;

  return (
    <>
      <PageHeader eyebrow="Inventory" title="Receive delivery">
        <button type="button" onClick={reset}>New delivery</button>
      </PageHeader>

      <div className="split">
        <div className="stack">
          <Card title="1 · Source">
            <div className="stack">
              <div className="pay-methods">
                <button type="button" aria-pressed={mode === 'order'} onClick={() => { setMode('order'); setLines([]); }} disabled={!canOrders || Boolean(result)}>Against supply order</button>
                <button type="button" aria-pressed={mode === 'supplier'} onClick={() => { setMode('supplier'); setLines([]); }} disabled={Boolean(result)}>Direct from supplier</button>
              </div>
              {result?.receipt.supplyOrderId ? (
                <div className="notice success">Booked against supply order #{result.receipt.supplyOrderId}. Start a new delivery to receive more.</div>
              ) : mode === 'order' ? (
                (orders.data ?? []).length === 0 ? <p className="faint">No submitted supply orders are waiting for delivery.</p> : (
                  <Field label="Supply order">
                    <select value={orderId} onChange={(event) => { setOrderId(event.target.value); setLines([]); }} disabled={Boolean(result)}>
                      <option value="">Select an order…</option>
                      {orders.data.map((o) => <option key={o.id} value={o.id}>#{o.id} · {o.items.length} line(s) · {o.status.replace('_', ' ')}</option>)}
                    </select>
                  </Field>
                )
              ) : (
                <Field label="Supplier">
                  <select value={supplierId} onChange={(event) => setSupplierId(event.target.value)} disabled={Boolean(result)}>
                    <option value="">Select a supplier…</option>
                    {(suppliers.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </Field>
              )}
              {order && (
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Product</th><th className="num">Ordered</th><th className="num">Received</th><th className="num">Remaining</th></tr></thead>
                    <tbody>{order.items.map((item) => (
                      <tr key={item.id}><td>{item.productNameSnapshot}</td><td className="num">{item.orderedQuantity}</td><td className="num">{item.receivedQuantity}</td><td className="num">{item.orderedQuantity - item.receivedQuantity}</td></tr>
                    ))}</tbody>
                  </table>
                  <div className="form-actions"><button type="button" onClick={fillRemaining} disabled={Boolean(result)}>Receive everything remaining</button></div>
                </div>
              )}
            </div>
          </Card>

          <Card title="2 · Scan items">
            <form className="scan-bar" onSubmit={scan}>
              <input ref={scanRef} value={ean} onChange={(event) => setEan(event.target.value.replace(/\s/g, ''))} placeholder="Scan EAN — Enter adds" aria-label="EAN" disabled={Boolean(result)} />
              <input className="qty" type="number" min="1" value={quantity} onChange={(event) => setQuantity(event.target.value)} aria-label="Quantity" disabled={Boolean(result)} />
              <button disabled={busy || Boolean(result)}>Add</button>
            </form>
          </Card>
        </div>

        <Card title="3 · Delivery">
          {lines.length === 0 ? <Empty>Scan items or fill from a supply order.</Empty> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Product</th><th className="num">Quantity</th><th /></tr></thead>
                <tbody>{lines.map((line, index) => (
                  <tr key={`${line.ean ?? line.productId}-${index}`}>
                    <td>{line.name}<div className="faint mono">{line.ean ?? `product #${line.productId}`}</div></td>
                    <td className="num"><input type="number" min="1" value={line.quantity} style={{ width: 90 }} disabled={Boolean(result)} onChange={(event) => setLines((current) => current.map((l, i) => (i === index ? { ...l, quantity: Number(event.target.value) } : l)))} /></td>
                    <td><button type="button" className="icon-button" disabled={Boolean(result)} onClick={() => setLines((current) => current.filter((_, i) => i !== index))} aria-label="Remove">×</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <div className="form-grid" style={{ marginTop: '1rem' }}>
            <Field label="Supplier's delivery note no."><input value={reference} onChange={(event) => setReference(event.target.value)} maxLength={200} disabled={Boolean(result)} /></Field>
            <Field label="Note"><input value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} disabled={Boolean(result)} /></Field>
          </div>
          <div className="form-actions">
            {result && <button type="button" onClick={submit} disabled={busy} title="Sends the same request again with the same idempotency key">Submit again (test retry)</button>}
            <button type="button" className="primary large" onClick={submit} disabled={busy || !canSubmit}>Book delivery into stock</button>
          </div>
          {result && (
            <div className="notice success" style={{ marginTop: '1rem' }}>
              Receipt <strong>#{result.receipt.id}</strong> {result.replayed && <Badge tone="warning">replayed</Badge>} · {result.receipt.items.length} line(s) ·
              value {money(result.receipt.items.reduce((sum, item) => sum + item.buyInPriceMinorSnapshot * item.quantity, 0), result.receipt.items[0]?.currency)}
              {order && <> · order now <StatusBadge status={order.status} /></>}
              {!order && result.receipt.supplyOrderId && <> · order fully received</>}
            </div>
          )}
          <p className="faint" style={{ marginTop: '0.8rem' }}>Idempotency key for this draft: <code>{draftKey.slice(0, 8)}…</code></p>
        </Card>
      </div>
    </>
  );
}
