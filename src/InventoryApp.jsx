import { useEffect, useState } from 'react';
import { notifySessionExpired } from './auth/session-events.js';

async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`/api/inventory${path}`, {
    method,
    credentials: 'same-origin',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (response.status === 401) notifySessionExpired();
  if (!response.ok) {
    const error = payload.error;
    const message = typeof error === 'string'
      ? error
      : error?.message ?? `${response.status} ${response.statusText}`;
    const details = Array.isArray(error?.details)
      ? error.details.map(({ field, issue }) => `${field ? `${field}: ` : ''}${issue}`).join(' ')
      : '';
    throw new Error([message, details].filter(Boolean).join(' '));
  }
  return payload.data ?? payload;
}

const idempotencyKey = () => crypto.randomUUID();
const toMinorUnits = (value) => Math.round(Number(value) * 100);

function InventoryApp() {
  const [products, setProducts] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [productId, setProductId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [orderId, setOrderId] = useState('');
  const [message, setMessage] = useState('Loading inventory…');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  async function run(action) {
    setBusy(true);
    setMessage('Working…');
    try {
      const value = await action();
      setResult(value);
      setMessage('Ready.');
      return value;
    } catch (error) {
      setMessage(error.message);
      setResult({ error: error.message });
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function refreshProducts() {
    const data = await api('/products?limit=100');
    setProducts(data.items);
    if (!productId && data.items[0]) setProductId(data.items[0].id);
    return data;
  }

  async function refreshSuppliers() {
    const data = await api('/suppliers');
    setSuppliers(data.items);
    if (!supplierId && data.items[0]) setSupplierId(data.items[0].id);
    return data;
  }

  useEffect(() => {
    let active = true;
    Promise.all([api('/products?limit=100'), api('/suppliers')]).then(([productData, supplierData]) => {
      if (!active) return;
      setProducts(productData.items);
      setSuppliers(supplierData.items);
      setProductId(productData.items[0]?.id ?? '');
      setSupplierId(supplierData.items[0]?.id ?? '');
      setMessage('Ready.');
    }).catch((error) => {
      if (active) setMessage(error.message);
    });
    return () => { active = false; };
  }, []);

  async function createProduct(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = {
      name: form.get('name'),
      ean: form.get('ean'),
      buyInPriceMinor: toMinorUnits(form.get('buyInPrice')),
      salePriceMinor: toMinorUnits(form.get('salePrice')),
      currency: form.get('currency'),
      ...(form.get('reorderLevel') === '' ? {} : { reorderLevel: Number(form.get('reorderLevel')) }),
    };
    const data = await run(() => api('/products', { method: 'POST', body }));
    if (data?.product) {
      setProductId(data.product.id);
      await run(refreshProducts);
    }
  }

  async function adjustStock(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const data = await run(() => api(`/products/${encodeURIComponent(productId)}/stock-adjustments`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey() },
      body: { delta: Number(form.get('delta')), reason: form.get('reason'), note: form.get('note') },
    }));
    if (data) await run(refreshProducts);
  }

  async function setReorderLevel(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const data = await run(() => api(`/products/${encodeURIComponent(productId)}/reorder-level`, {
      method: 'PUT', body: { minimumQuantity: Number(form.get('minimumQuantity')) },
    }));
    if (data) await run(refreshProducts);
  }

  async function createSupplier(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const data = await run(() => api('/suppliers', {
      method: 'POST',
      body: { name: form.get('name'), ...(form.get('email') ? { email: form.get('email') } : {}) },
    }));
    if (data?.supplier) {
      setSupplierId(data.supplier.id);
      await run(refreshSuppliers);
    }
  }

  async function createSupplyOrder(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const data = await run(() => api('/supply-orders', {
      method: 'POST',
      body: {
        supplierId,
        items: [{ productId, orderedQuantity: Number(form.get('quantity')) }],
        note: form.get('note'),
      },
    }));
    if (data?.order) setOrderId(data.order.id);
  }

  async function submitSupplyOrder() {
    const data = await run(() => api(`/supply-orders/${encodeURIComponent(orderId)}/submit`, { method: 'POST' }));
    return data;
  }

  async function receiveDelivery(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const data = await run(() => api('/deliveries/receipts', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey() },
      body: {
        ...(orderId ? { supplyOrderId: orderId } : {}),
        ...(form.get('reference') ? { supplierDeliveryReference: form.get('reference') } : {}),
        items: [{ ean: form.get('ean'), quantity: Number(form.get('quantity')) }],
        note: form.get('note'),
      },
    }));
    if (data) await run(refreshProducts);
  }

  const canUse = !busy;

  return (
    <main>
      <header>
        <h1>Inventory module</h1>
        <p role="status">{message}</p>
      </header>

      <section>
        <h2>Products</h2>
        <button type="button" onClick={() => run(refreshProducts)} disabled={!canUse}>Refresh product list</button>
        <form onSubmit={createProduct}>
          <fieldset disabled={!canUse}>
            <legend>Create product</legend>
            <label>Name <input name="name" required /></label>{' '}
            <label>EAN <input name="ean" defaultValue="4006381333931" required /></label>{' '}
            <label>Buy-in price <input name="buyInPrice" type="number" min="0" step="0.01" required /></label>{' '}
            <label>Sale price <input name="salePrice" type="number" min="0" step="0.01" required /></label>{' '}
            <label>Currency <input name="currency" defaultValue="EUR" maxLength="3" required /></label>{' '}
            <label>Reorder level <input name="reorderLevel" type="number" min="0" step="1" /></label>{' '}
            <button>Create product</button>
          </fieldset>
        </form>
        <table>
          <thead><tr><th>Name</th><th>EAN</th><th>Stock</th><th>Reorder at</th><th>Sale price</th><th>Product ID</th></tr></thead>
          <tbody>{products.map((product) => (
            <tr key={product.id}>
              <td>{product.name}</td><td>{product.ean}</td><td>{product.stockQuantity}</td>
              <td>{product.reorderLevel ?? '—'}</td>
              <td>{(product.pricing.salePriceMinor / 100).toFixed(2)} {product.pricing.currency}</td>
              <td><button type="button" onClick={() => setProductId(product.id)}>{product.id}</button></td>
            </tr>
          ))}</tbody>
        </table>
      </section>

      <section>
        <h2>Stock</h2>
        <p>Selected product: {productId || 'create or select a product above'}</p>
        <form onSubmit={adjustStock}>
          <fieldset disabled={!canUse || !productId}>
            <legend>Adjust stock</legend>
            <label>Quantity change (+ or −) <input name="delta" type="number" step="1" required /></label>{' '}
            <label>Reason <select name="reason"><option value="manual_adjustment">Manual adjustment</option><option value="correction">Correction</option></select></label>{' '}
            <label>Note <input name="note" /></label>{' '}
            <button>Apply adjustment</button>
          </fieldset>
        </form>
        <form onSubmit={setReorderLevel}>
          <fieldset disabled={!canUse || !productId}>
            <legend>Set reorder level</legend>
            <label>Minimum quantity <input name="minimumQuantity" type="number" min="0" step="1" required /></label>{' '}
            <button>Save reorder level</button>
          </fieldset>
        </form>
        <button type="button" onClick={() => run(() => api('/reorder-items'))} disabled={!canUse}>List reorder items</button>{' '}
        <button type="button" onClick={() => run(() => api(`/products/${encodeURIComponent(productId)}/stock-movements`))} disabled={!canUse || !productId}>List stock movements</button>
      </section>

      <section>
        <h2>Suppliers and receiving</h2>
        <form onSubmit={createSupplier}>
          <fieldset disabled={!canUse}>
            <legend>Create supplier</legend>
            <label>Name <input name="name" required /></label>{' '}
            <label>Email <input name="email" type="email" /></label>{' '}
            <button>Create supplier</button>
          </fieldset>
        </form>
        <button type="button" onClick={() => run(refreshSuppliers)} disabled={!canUse}>Refresh suppliers</button>
        <ul>{suppliers.map((supplier) => <li key={supplier.id}><button type="button" onClick={() => setSupplierId(supplier.id)}>{supplier.name} — {supplier.id}</button></li>)}</ul>

        <form onSubmit={createSupplyOrder}>
          <fieldset disabled={!canUse || !supplierId || !productId}>
            <legend>Create supply order for selected supplier and product</legend>
            <label>Quantity <input name="quantity" type="number" min="1" step="1" required /></label>{' '}
            <label>Note <input name="note" /></label>{' '}
            <button>Create draft order</button>
          </fieldset>
        </form>
        <form onSubmit={(event) => { event.preventDefault(); void submitSupplyOrder(); }}>
          <label>Supply order ID <input value={orderId} onChange={(event) => setOrderId(event.target.value)} /></label>{' '}
          <button disabled={!canUse || !orderId}>Submit supply order</button>
        </form>
        <form onSubmit={receiveDelivery}>
          <fieldset disabled={!canUse}>
            <legend>Receive delivery</legend>
            <label>Product EAN <input key={productId} name="ean" required defaultValue={products.find((product) => product.id === productId)?.ean ?? ''} /></label>{' '}
            <label>Quantity received <input name="quantity" type="number" min="1" step="1" required /></label>{' '}
            <label>Delivery reference <input name="reference" /></label>{' '}
            <label>Note <input name="note" /></label>{' '}
            <button>Receive delivery</button>
          </fieldset>
        </form>
        <button type="button" onClick={() => run(() => api('/delivery-receipts'))} disabled={!canUse}>List delivery receipts</button>{' '}
        <button type="button" onClick={() => run(() => api('/supply-orders'))} disabled={!canUse}>List supply orders</button>
      </section>

      <section>
        <h2>Last API response</h2>
        <pre>{result === null ? 'No request yet.' : JSON.stringify(result, null, 2)}</pre>
      </section>
    </main>
  );
}

export default InventoryApp;
