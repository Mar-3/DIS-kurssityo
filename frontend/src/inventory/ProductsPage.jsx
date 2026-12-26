import { useState } from 'react';
import { api, dateTime, fromMinor, hasPermission, money, newKey, toMinor } from '../lib/api.js';
import { Badge, Card, Drawer, Empty, Field, PageHeader, Stat, StatusBadge, formValues, useAction, useLoader } from '../lib/ui.jsx';

export const marginPercent = (buyIn, sale) => (sale > 0 ? ((sale - buyIn) / sale) * 100 : null);

export function stockTone(product) {
  if (product.reorderLevel !== null && product.stockQuantity <= product.reorderLevel) return 'warning';
  return product.stockQuantity === 0 ? 'danger' : 'success';
}

export default function ProductsPage({ user }) {
  const [filters, setFilters] = useState({ q: '', active: '', belowReorderLevel: '', locationId: '' });
  const products = useLoader(() => api('/inventory/products', { query: { ...filters, limit: 100 } }).then((data) => data.items), [filters]);
  const locations = useLoader(() => api('/inventory/locations').then((data) => data.items));
  const [selectedId, setSelectedId] = useState(null);
  const [creating, setCreating] = useState(false);
  const canManage = hasPermission(user, 'inventory.products.manage');
  const items = products.data ?? [];
  const setFilter = (key) => (event) => setFilters((current) => ({ ...current, [key]: event.target.value }));

  return (
    <>
      <PageHeader eyebrow="Inventory" title="Products & stock">
        <button type="button" onClick={products.reload}>Refresh</button>
        {canManage && <button type="button" className="primary" onClick={() => setCreating(true)}>New product</button>}
      </PageHeader>

      <div className="stats">
        <Stat label="Products" value={items.length} />
        <Stat label="Units in stock" value={items.reduce((sum, product) => sum + product.stockQuantity, 0)} />
        <Stat label="At or below reorder level" value={items.filter((product) => stockTone(product) === 'warning').length} tone="warning" />
        <Stat label="Out of stock" value={items.filter((product) => product.active && product.stockQuantity === 0).length} tone="danger" />
      </div>

      <Card className="flush" title="Catalog" actions={(
        <div className="row">
          <input placeholder="Search name or EAN" value={filters.q} onChange={setFilter('q')} style={{ width: 220 }} />
          <select value={filters.active} onChange={setFilter('active')} style={{ width: 'auto' }}>
            <option value="">All statuses</option><option value="true">Active</option><option value="false">Inactive</option>
          </select>
          <select value={filters.locationId} onChange={setFilter('locationId')} style={{ width: 'auto' }}>
            <option value="">All locations</option>
            {(locations.data ?? []).map((location) => <option key={location.id} value={location.id}>{location.code} · {location.name}</option>)}
          </select>
          <label className="checkbox"><input type="checkbox" checked={filters.belowReorderLevel === 'true'} onChange={(event) => setFilters((current) => ({ ...current, belowReorderLevel: event.target.checked ? 'true' : '' }))} /> Needs reorder</label>
        </div>
      )}>
        {items.length === 0 ? <Empty>{products.loading ? 'Loading…' : 'No products match.'}</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>ID</th><th>Product</th><th>EAN</th><th className="num">Stock</th><th className="num">Reorder at</th><th className="num">Buy-in</th><th className="num">Sale</th><th className="num">Margin</th><th>Status</th></tr></thead>
              <tbody>
                {items.map((product) => (
                  <tr key={product.id} className={`clickable ${product.active ? '' : 'inactive'}`} onClick={() => setSelectedId(product.id)}>
                    <td className="mono">{product.id}</td>
                    <td><strong>{product.name}</strong></td>
                    <td className="mono">{product.ean}</td>
                    <td className="num"><Badge tone={stockTone(product)}>{product.stockQuantity}</Badge></td>
                    <td className="num">{product.reorderLevel ?? '—'}</td>
                    <td className="num">{money(product.pricing.buyInPriceMinor, product.pricing.currency)}</td>
                    <td className="num">{money(product.pricing.salePriceMinor, product.pricing.currency)}</td>
                    <td className="num">{product.pricing.grossMarginPercent === null ? '—' : `${product.pricing.grossMarginPercent.toFixed(1)} %`}</td>
                    <td>{product.active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {creating && <CreateProductDrawer onClose={() => setCreating(false)} onCreated={(product) => { setCreating(false); void products.reload(); setSelectedId(product.id); }} />}
      {selectedId && <ProductDrawer productId={selectedId} user={user} locations={locations.data ?? []} onClose={() => setSelectedId(null)} onChanged={products.reload} />}
    </>
  );
}

function PricingFields({ defaults = {} }) {
  const [buyIn, setBuyIn] = useState(defaults.buyIn ?? '');
  const [sale, setSale] = useState(defaults.sale ?? '');
  const margin = marginPercent(toMinor(buyIn || 0), toMinor(sale || 0));
  return (
    <>
      <Field label="Buy-in price"><input name="buyInPrice" type="number" min="0" step="0.01" value={buyIn} onChange={(event) => setBuyIn(event.target.value)} required /></Field>
      <Field label="Sale price"><input name="salePrice" type="number" min="0" step="0.01" value={sale} onChange={(event) => setSale(event.target.value)} required /></Field>
      <Field label="Currency"><input name="currency" defaultValue={defaults.currency ?? 'EUR'} maxLength={3} pattern="[A-Z]{3}" required /></Field>
      <Field label="Gross margin">
        <input readOnly value={margin === null ? '—' : `${margin.toFixed(1)} % · ${money(toMinor(sale || 0) - toMinor(buyIn || 0))}`} className={margin !== null && margin < 0 ? 'negative' : ''} />
      </Field>
    </>
  );
}

function CreateProductDrawer({ onClose, onCreated }) {
  const [run, busy] = useAction();
  async function submit(event) {
    const values = formValues(event);
    const result = await run(() => api('/inventory/products', {
      method: 'POST',
      body: {
        name: values.name,
        ean: values.ean,
        buyInPriceMinor: toMinor(values.buyInPrice),
        salePriceMinor: toMinor(values.salePrice),
        currency: values.currency,
        ...(values.reorderLevel === '' ? {} : { reorderLevel: Number(values.reorderLevel) }),
      },
    }), (data) => `Created ${data.product.name}`);
    if (result?.product) onCreated(result.product);
  }
  return (
    <Drawer title="New product" onClose={onClose}>
      <form onSubmit={submit}>
        <fieldset disabled={busy} className="form-grid">
          <Field label="Name" wide><input name="name" required maxLength={200} autoFocus /></Field>
          <Field label="EAN" hint="8, 12, 13 or 14 digits with a valid check digit"><input name="ean" required inputMode="numeric" /></Field>
          <Field label="Reorder level"><input name="reorderLevel" type="number" min="0" step="1" /></Field>
          <PricingFields />
        </fieldset>
        <div className="form-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Create product</button></div>
      </form>
      <p className="faint">New products start with zero stock. Receive a delivery or adjust stock to add units. The product appears in the Sales checkout immediately.</p>
    </Drawer>
  );
}

function ProductDrawer({ productId, user, locations, onClose, onChanged }) {
  const product = useLoader(() => api(`/inventory/products/${productId}`).then((data) => data.product), [productId]);
  const canStock = hasPermission(user, 'inventory.stock.read');
  const movements = useLoader(() => (canStock ? api(`/inventory/products/${productId}/stock-movements`).then((data) => data.items) : Promise.resolve([])), [productId]);
  const stock = useLoader(() => (canStock ? api(`/inventory/products/${productId}/stock`) : Promise.resolve(null)), [productId]);
  const productSuppliers = useLoader(() => api(`/inventory/products/${productId}/suppliers`).then((data) => data.items), [productId]);
  const canSuppliers = hasPermission(user, 'inventory.suppliers.manage');
  const allSuppliers = useLoader(() => (canSuppliers ? api('/inventory/suppliers').then((data) => data.items) : Promise.resolve([])));
  const [run, busy] = useAction();
  const can = (permission) => hasPermission(user, `inventory.${permission}`);
  const p = product.data;

  async function refresh() {
    await Promise.all([product.reload(), movements.reload(), stock.reload(), productSuppliers.reload()]);
    void onChanged();
  }
  const act = async (action, message) => {
    const result = await run(action, message);
    if (result) await refresh();
    return result;
  };

  if (!p) return <Drawer title="Product" onClose={onClose}><Empty>Loading…</Empty></Drawer>;
  const assigned = locations.filter((location) => p.locationIds.includes(location.id));
  const unassigned = locations.filter((location) => location.active && !p.locationIds.includes(location.id));
  const linkable = (allSuppliers.data ?? []).filter((supplier) => supplier.active && !(productSuppliers.data ?? []).some(({ id }) => id === supplier.id));

  return (
    <Drawer title={`${p.name} · #${p.id}`} onClose={onClose}>
      <div className="stats">
        <Stat label="In stock" value={p.stockQuantity} tone={stockTone(p)} />
        {stock.data && <Stat label="On hold" value={stock.data.heldQuantity} />}
        <Stat label="Reorder at" value={p.reorderLevel ?? '—'} />
        <Stat label="Margin" value={p.pricing.grossMarginPercent === null ? '—' : `${p.pricing.grossMarginPercent.toFixed(1)} %`} />
        <Stat label="Version" value={p.version} />
      </div>

      {can('products.manage') && (
        <Card title="Details">
          <form key={`${p.name}|${p.ean}|${p.active}`} onSubmit={(event) => {
            const values = formValues(event);
            // `expected` makes the server refuse the edit if someone else changed the product meanwhile.
            void act(() => api(`/inventory/products/${p.id}`, {
              method: 'PATCH',
              body: { name: values.name, ean: values.ean, active: values.active === 'true', expected: { name: p.name, ean: p.ean, active: p.active } },
            }), 'Product updated');
          }}>
            <fieldset disabled={busy} className="form-grid">
              <Field label="Name" wide><input name="name" defaultValue={p.name} required /></Field>
              <Field label="EAN"><input name="ean" defaultValue={p.ean} required /></Field>
              <Field label="Status"><select name="active" defaultValue={String(p.active)}><option value="true">Active</option><option value="false">Inactive (not sellable)</option></select></Field>
            </fieldset>
            <div className="form-actions"><button className="primary" disabled={busy}>Save details</button></div>
          </form>
        </Card>
      )}

      <Card title="Pricing" actions={<span className="faint">updated {dateTime(p.pricing.updatedAt)}</span>}>
        {can('prices.manage') ? (
          <form key={p.version} onSubmit={(event) => {
            const values = formValues(event);
            void act(() => api(`/inventory/products/${p.id}/pricing`, { method: 'PUT', body: { buyInPriceMinor: toMinor(values.buyInPrice), salePriceMinor: toMinor(values.salePrice), currency: values.currency, expected: { buyInPriceMinor: p.pricing.buyInPriceMinor, salePriceMinor: p.pricing.salePriceMinor, currency: p.pricing.currency } } }), 'Prices updated and published to checkout');
          }}>
            <fieldset disabled={busy} className="form-grid">
              <PricingFields defaults={{ buyIn: fromMinor(p.pricing.buyInPriceMinor), sale: fromMinor(p.pricing.salePriceMinor), currency: p.pricing.currency }} />
            </fieldset>
            <div className="form-actions"><button className="primary" disabled={busy}>Save prices</button></div>
          </form>
        ) : (
          <dl className="details">
            <dt>Buy-in</dt><dd>{money(p.pricing.buyInPriceMinor, p.pricing.currency)}</dd>
            <dt>Sale</dt><dd>{money(p.pricing.salePriceMinor, p.pricing.currency)}</dd>
          </dl>
        )}
      </Card>

      {(can('stock.adjust') || can('products.manage')) && (
        <Card title="Stock">
          <div className="stack">
            {stock.data && stock.data.heldQuantity > stock.data.quantity && (
              <div className="notice warning" role="alert">
                Only {stock.data.quantity} in stock, but {stock.data.heldQuantity} on hold for orders at the tills. Some of those orders cannot be fulfilled: check the count, or tell the tills.
              </div>
            )}
            {can('stock.adjust') && (
              <form onSubmit={(event) => {
                const form = event.currentTarget;
                const values = formValues(event);
                void act(() => api(`/inventory/products/${p.id}/stock-adjustments`, {
                  method: 'POST', idempotencyKey: newKey(),
                  body: { delta: Number(values.delta), reason: values.reason, ...(values.note ? { note: values.note } : {}) },
                }), (data) => `Stock is now ${data.adjustment.quantityAfter}`).then((ok) => ok && form.reset());
              }}>
                <fieldset disabled={busy} className="form-grid">
                  <Field label="Change (+/−)"><input name="delta" type="number" step="1" required /></Field>
                  <Field label="Reason"><select name="reason"><option value="manual_adjustment">Manual adjustment</option><option value="correction">Stocktake correction</option></select></Field>
                  <Field label="Note"><input name="note" maxLength={1000} /></Field>
                  <button disabled={busy}>Adjust stock</button>
                </fieldset>
              </form>
            )}
            {can('products.manage') && (
              <form onSubmit={(event) => {
                const values = formValues(event);
                void act(() => api(`/inventory/products/${p.id}/reorder-level`, { method: 'PUT', body: { minimumQuantity: Number(values.minimumQuantity) } }), 'Reorder level saved');
              }}>
                <fieldset disabled={busy} className="form-grid">
                  <Field label="Reorder level" hint="Listed for reordering at or below this quantity"><input name="minimumQuantity" type="number" min="0" step="1" defaultValue={p.reorderLevel ?? ''} required /></Field>
                  <button disabled={busy}>Save reorder level</button>
                </fieldset>
              </form>
            )}
          </div>
        </Card>
      )}

      <Card title="Locations">
        {assigned.length === 0 ? <p className="faint">Not assigned to a shelf or storage location.</p> : (
          <div className="row">
            {assigned.map((location) => (
              <span key={location.id} className="badge badge-neutral" style={{ gap: '0.4rem', textTransform: 'none' }}>
                {location.code} · {location.name}
                {can('products.manage') && <button type="button" className="icon-button" style={{ fontSize: '0.9rem', padding: 0 }} onClick={() => act(() => api(`/inventory/products/${p.id}/locations/${location.id}`, { method: 'DELETE' }), 'Location removed')} aria-label={`Remove ${location.code}`}>×</button>}
              </span>
            ))}
          </div>
        )}
        {can('products.manage') && unassigned.length > 0 && (
          <form className="form-row" style={{ marginTop: '0.8rem' }} onSubmit={(event) => {
            const values = formValues(event);
            void act(() => api(`/inventory/products/${p.id}/locations/${values.locationId}`, { method: 'PUT' }), 'Location assigned');
          }}>
            <Field label="Assign location"><select name="locationId">{unassigned.map((location) => <option key={location.id} value={location.id}>{location.code} · {location.name}</option>)}</select></Field>
            <button disabled={busy}>Assign</button>
          </form>
        )}
      </Card>

      <Card title="Suppliers">
        {(productSuppliers.data ?? []).length === 0 ? <p className="faint">No suppliers linked. Link one before ordering this product.</p> : (
          <ul style={{ margin: 0, paddingLeft: '1.1rem' }}>{productSuppliers.data.map((supplier) => <li key={supplier.id}>{supplier.name} {supplier.active ? '' : <Badge>inactive</Badge>}</li>)}</ul>
        )}
        {canSuppliers && linkable.length > 0 && (
          <form className="form-row" style={{ marginTop: '0.8rem' }} onSubmit={(event) => {
            const values = formValues(event);
            void act(() => api(`/inventory/products/${p.id}/suppliers/${values.supplierId}`, { method: 'PUT', body: values.code ? { supplierProductCode: values.code } : {} }), 'Supplier linked');
          }}>
            <Field label="Link supplier"><select name="supplierId">{linkable.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></Field>
            <Field label="Supplier's product code"><input name="code" maxLength={120} /></Field>
            <button disabled={busy}>Link</button>
          </form>
        )}
      </Card>

      {canStock && <Card title="Stock movements" className="flush">
        {(movements.data ?? []).length === 0 ? <Empty>No stock movements yet.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>When</th><th>Reason</th><th className="num">Change</th><th className="num">After</th><th>Reference</th><th>By</th></tr></thead>
              <tbody>
                {[...movements.data].reverse().map((movement) => (
                  <tr key={movement.id}>
                    <td className="nowrap">{dateTime(movement.occurredAt)}</td>
                    <td><StatusBadge status={movement.reason} /></td>
                    <td className="num" style={{ color: movement.delta < 0 ? 'var(--danger)' : 'var(--success)' }}>{movement.delta > 0 ? `+${movement.delta}` : movement.delta}</td>
                    <td className="num">{movement.quantityAfter}</td>
                    <td className="mono" title={movement.referenceId}>{movement.referenceId.slice(0, 12)}</td>
                    <td>{movement.employeeId ? `#${movement.employeeId}` : 'checkout'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>}
    </Drawer>
  );
}
