import { useEffect, useState } from 'react';
import { api, dateTime, money } from '../lib/api.js';
import { Card, Drawer, Empty, Field, PageHeader, StatusBadge, formValues, useAction, useLoader } from '../lib/ui.jsx';

const statuses = ['draft', 'submitted', 'partially_received', 'received', 'cancelled'];
const orderValue = (order) => order.items.reduce((sum, item) => sum + item.unitBuyInPriceMinorSnapshot * item.orderedQuantity, 0);

export default function SupplyOrdersPage({ navigate }) {
  const [status, setStatus] = useState('');
  const orders = useLoader(() => api('/inventory/supply-orders', { query: { status } }).then((data) => data.items), [status]);
  const suppliers = useLoader(() => api('/inventory/suppliers').then((data) => data.items));
  const [selectedId, setSelectedId] = useState(null);
  const [creating, setCreating] = useState(false);
  const supplierName = (id) => (suppliers.data ?? []).find((supplier) => supplier.id === id)?.name ?? `#${id}`;
  const items = [...(orders.data ?? [])].reverse();

  return (
    <>
      <PageHeader eyebrow="Inventory" title="Supply orders">
        <button type="button" onClick={orders.reload}>Refresh</button>
        <button type="button" className="primary" onClick={() => setCreating(true)}>New supply order</button>
      </PageHeader>

      <Card className="flush" title="Orders" actions={(
        <select value={status} onChange={(event) => setStatus(event.target.value)} style={{ width: 'auto' }}>
          <option value="">All statuses</option>
          {statuses.map((value) => <option key={value} value={value}>{value.replace('_', ' ')}</option>)}
        </select>
      )}>
        {items.length === 0 ? <Empty>{orders.loading ? 'Loading…' : 'No supply orders.'}</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Order</th><th>Supplier</th><th>Status</th><th>Created</th><th>Expected</th><th className="num">Lines</th><th className="num">Received</th><th className="num">Value</th></tr></thead>
              <tbody>{items.map((order) => {
                const ordered = order.items.reduce((sum, item) => sum + item.orderedQuantity, 0);
                const received = order.items.reduce((sum, item) => sum + item.receivedQuantity, 0);
                return (
                  <tr key={order.id} className="clickable" onClick={() => setSelectedId(order.id)}>
                    <td className="mono">#{order.id}</td>
                    <td>{supplierName(order.supplierId)}</td>
                    <td><StatusBadge status={order.status} /></td>
                    <td className="nowrap">{dateTime(order.createdAt)}</td>
                    <td className="nowrap">{order.expectedAt ? dateTime(order.expectedAt) : '—'}</td>
                    <td className="num">{order.items.length}</td>
                    <td className="num">{received} / {ordered}</td>
                    <td className="num">{money(orderValue(order), order.items[0]?.currency)}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
      </Card>

      {creating && <CreateOrderDrawer suppliers={(suppliers.data ?? []).filter((s) => s.active)} onClose={() => setCreating(false)} onCreated={(order) => { setCreating(false); void orders.reload(); setSelectedId(order.id); }} />}
      {selectedId && <OrderDrawer orderId={selectedId} supplierName={supplierName} navigate={navigate} onClose={() => setSelectedId(null)} onChanged={orders.reload} />}
    </>
  );
}

export function CreateOrderDrawer({ suppliers, onClose, onCreated, initialLines = [], initialSupplierId = '' }) {
  const [supplierId, setSupplierId] = useState(initialSupplierId || suppliers[0]?.id || '');
  const products = useLoader(() => (supplierId ? api(`/inventory/suppliers/${supplierId}/products`).then((data) => data.items.filter((p) => p.active)) : Promise.resolve([])), [supplierId]);
  const [lines, setLines] = useState(initialLines.length ? initialLines : [{ productId: '', orderedQuantity: 1 }]);
  const [run, busy] = useAction();
  const available = products.data ?? [];
  const [dropped, setDropped] = useState([]);
  // Pre-filled lines (from the reorder list) keep only products this supplier delivers.
  useEffect(() => {
    if (!products.data || !initialLines.length || supplierId !== initialSupplierId) return;
    const linked = new Set(products.data.map((product) => product.id));
    const kept = initialLines.filter((line) => linked.has(line.productId));
    setDropped(initialLines.length - kept.length);
    setLines(kept.length ? kept : [{ productId: '', orderedQuantity: 1 }]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products.data]);
  const priceOf = (productId) => available.find((product) => product.id === productId)?.pricing;
  const total = lines.reduce((sum, line) => sum + (priceOf(line.productId)?.buyInPriceMinor ?? 0) * Number(line.orderedQuantity || 0), 0);

  async function submit(event) {
    const values = formValues(event);
    const result = await run(() => api('/inventory/supply-orders', {
      method: 'POST',
      body: {
        supplierId,
        items: lines.filter((line) => line.productId).map((line) => ({ productId: line.productId, orderedQuantity: Number(line.orderedQuantity) })),
        ...(values.expectedAt ? { expectedAt: new Date(values.expectedAt).toISOString() } : {}),
        ...(values.note ? { note: values.note } : {}),
      },
    }), (data) => `Draft order #${data.order.id} created`);
    if (result?.order) onCreated(result.order);
  }

  return (
    <Drawer title="New supply order" onClose={onClose}>
      {suppliers.length === 0 ? <div className="notice warning">Create a supplier first, then link it to products on the product page.</div> : (
        <form onSubmit={submit} className="stack">
          <Field label="Supplier">
            <select value={supplierId} onChange={(event) => { setSupplierId(event.target.value); setLines([{ productId: '', orderedQuantity: 1 }]); }}>
              {suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}
            </select>
          </Field>
          {dropped > 0 && <div className="notice warning">{dropped} reorder item(s) are not supplied by this supplier and were left out.</div>}
          {available.length === 0 && !products.loading && <div className="notice warning">This supplier has no linked active products. Link products on Products & stock → a product → Suppliers.</div>}
          <div className="lines-editor">
            {lines.map((line, index) => (
              <div className="line-row" key={index}>
                <Field label={index === 0 ? 'Product' : ''}>
                  <select value={line.productId} required onChange={(event) => setLines((current) => current.map((l, i) => (i === index ? { ...l, productId: event.target.value } : l)))}>
                    <option value="">Select…</option>
                    {available.map((product) => (
                      <option key={product.id} value={product.id} disabled={lines.some((l, i) => i !== index && l.productId === product.id)}>
                        {product.name} · stock {product.stockQuantity} · {money(product.pricing.buyInPriceMinor, product.pricing.currency)}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label={index === 0 ? 'Quantity' : ''}><input type="number" min="1" step="1" required value={line.orderedQuantity} onChange={(event) => setLines((current) => current.map((l, i) => (i === index ? { ...l, orderedQuantity: event.target.value } : l)))} /></Field>
                <button type="button" className="icon-button" onClick={() => setLines((current) => current.filter((_, i) => i !== index))} disabled={lines.length === 1} aria-label="Remove line">×</button>
              </div>
            ))}
            <div><button type="button" className="small" onClick={() => setLines((current) => [...current, { productId: '', orderedQuantity: 1 }])} disabled={lines.length >= available.length}>+ Add line</button></div>
          </div>
          <div className="form-grid">
            <Field label="Expected delivery"><input name="expectedAt" type="date" /></Field>
            <Field label="Note"><input name="note" maxLength={1000} /></Field>
          </div>
          <p>Estimated value at current buy-in prices: <strong>{money(total)}</strong></p>
          <div className="form-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || available.length === 0}>Create draft</button></div>
        </form>
      )}
    </Drawer>
  );
}

function OrderDrawer({ orderId, supplierName, navigate, onClose, onChanged }) {
  const order = useLoader(() => api(`/inventory/supply-orders/${orderId}`).then((data) => data.order), [orderId]);
  const [run, busy] = useAction();
  const o = order.data;
  const act = async (action, message) => {
    const result = await run(action, message);
    if (result) { await order.reload(); void onChanged(); }
  };
  if (!o) return <Drawer title="Supply order" onClose={onClose}><Empty>Loading…</Empty></Drawer>;

  return (
    <Drawer title={`Supply order #${o.id}`} onClose={onClose}>
      <dl className="details">
        <dt>Status</dt><dd><StatusBadge status={o.status} /></dd>
        <dt>Supplier</dt><dd>{supplierName(o.supplierId)}</dd>
        <dt>Created</dt><dd>{dateTime(o.createdAt)} by #{o.createdByEmployeeId}</dd>
        {o.expectedAt && <><dt>Expected</dt><dd>{dateTime(o.expectedAt)}</dd></>}
        {o.submittedAt && <><dt>Submitted</dt><dd>{dateTime(o.submittedAt)}</dd></>}
        {o.receivedAt && <><dt>Received</dt><dd>{dateTime(o.receivedAt)}</dd></>}
        {o.cancelledAt && <><dt>Cancelled</dt><dd>{dateTime(o.cancelledAt)}</dd></>}
        {o.note && <><dt>Note</dt><dd style={{ whiteSpace: 'pre-line' }}>{o.note}</dd></>}
      </dl>
      <Card className="flush" title="Lines">
        <div className="table-wrap">
          <table>
            <thead><tr><th>Product</th><th className="num">Ordered</th><th className="num">Received</th><th className="num">Unit price</th><th className="num">Line value</th></tr></thead>
            <tbody>{o.items.map((item) => (
              <tr key={item.id}>
                <td>{item.productNameSnapshot}</td>
                <td className="num">{item.orderedQuantity}</td>
                <td className="num">{item.receivedQuantity}</td>
                <td className="num">{money(item.unitBuyInPriceMinorSnapshot, item.currency)}</td>
                <td className="num">{money(item.unitBuyInPriceMinorSnapshot * item.orderedQuantity, item.currency)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </Card>
      <p>Order value: <strong>{money(orderValue(o), o.items[0]?.currency)}</strong> <span className="faint">(buy-in prices fixed when the order was created)</span></p>
      <div className="row">
        {o.status === 'draft' && <button type="button" className="primary" disabled={busy} onClick={() => act(() => api(`/inventory/supply-orders/${o.id}/submit`, { method: 'POST' }), 'Order submitted to supplier')}>Submit to supplier</button>}
        {(o.status === 'submitted' || o.status === 'partially_received') && <button type="button" className="primary" onClick={() => navigate('receiving')}>Receive delivery…</button>}
      </div>
      {(o.status === 'draft' || o.status === 'submitted' || o.status === 'partially_received') && (
        <form className="form-row" onSubmit={(event) => {
          const values = formValues(event);
          void act(() => api(`/inventory/supply-orders/${o.id}/cancel`, { method: 'POST', body: { reason: values.reason } }), 'Order cancelled');
        }}>
          <Field label="Cancellation reason"><input name="reason" required maxLength={500} /></Field>
          <button className="danger" disabled={busy}>{o.status === 'partially_received' ? 'Cancel remaining items' : 'Cancel order'}</button>
        </form>
      )}
    </Drawer>
  );
}
