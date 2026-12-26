import { useState } from 'react';
import { api, dateTime, hasPermission, money } from '../lib/api.js';
import { Badge, Card, Drawer, Empty, Field, PageHeader, formValues, useAction, useLoader } from '../lib/ui.jsx';

const optional = (values, keys) => Object.fromEntries(keys.filter((key) => values[key]).map((key) => [key, values[key]]));

export default function SuppliersPage({ user }) {
  const canManage = hasPermission(user, 'inventory.suppliers.manage');
  const [query, setQuery] = useState('');
  const suppliers = useLoader(() => api('/inventory/suppliers', { query: { q: query } }).then((data) => data.items), [query]);
  const [selectedId, setSelectedId] = useState(null);
  const [run, busy] = useAction();

  async function create(event) {
    const form = event.currentTarget;
    const values = formValues(event);
    const result = await run(() => api('/inventory/suppliers', {
      method: 'POST',
      body: { name: values.name, ...optional(values, ['externalReference', 'contact', 'email', 'phone', 'address']) },
    }), (data) => `Supplier ${data.supplier.name} created`);
    if (result?.supplier) { form.reset(); void suppliers.reload(); }
  }

  return (
    <>
      <PageHeader eyebrow="Inventory" title="Suppliers" />
      <div className="split">
        <Card className="flush" title="Suppliers" actions={<input placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} style={{ width: 200 }} />}>
          {(suppliers.data ?? []).length === 0 ? <Empty>{suppliers.loading ? 'Loading…' : 'No suppliers yet.'}</Empty> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>ID</th><th>Name</th><th>Reference</th><th>Contact</th><th>Status</th></tr></thead>
                <tbody>{suppliers.data.map((supplier) => (
                  <tr key={supplier.id} className={`clickable ${supplier.active ? '' : 'inactive'}`} onClick={() => setSelectedId(supplier.id)}>
                    <td className="mono">{supplier.id}</td>
                    <td><strong>{supplier.name}</strong></td>
                    <td className="mono">{supplier.externalReference ?? '—'}</td>
                    <td>{[supplier.contact, supplier.email, supplier.phone].filter(Boolean).join(' · ') || '—'}</td>
                    <td>{supplier.active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </Card>
        {canManage && <Card title="New supplier">
          <form onSubmit={create}>
            <fieldset disabled={busy} className="form-grid">
              <Field label="Name" wide><input name="name" required maxLength={200} /></Field>
              <Field label="Supplier ID / reference" hint="Unique, optional"><input name="externalReference" maxLength={120} /></Field>
              <Field label="Contact person"><input name="contact" maxLength={200} /></Field>
              <Field label="Email"><input name="email" type="email" maxLength={254} /></Field>
              <Field label="Phone"><input name="phone" maxLength={80} /></Field>
              <Field label="Address" wide><input name="address" maxLength={1000} /></Field>
            </fieldset>
            <div className="form-actions"><button className="primary" disabled={busy}>Create supplier</button></div>
          </form>
        </Card>}
      </div>
      {selectedId && <SupplierDrawer supplierId={selectedId} canManage={canManage} onClose={() => setSelectedId(null)} onChanged={suppliers.reload} />}
    </>
  );
}

function SupplierDrawer({ supplierId, canManage, onClose, onChanged }) {
  const detail = useLoader(() => api(`/inventory/suppliers/${supplierId}`), [supplierId]);
  const [run, busy] = useAction();
  const supplier = detail.data?.supplier;
  if (!supplier) return <Drawer title="Supplier" onClose={onClose}><Empty>Loading…</Empty></Drawer>;

  async function save(event) {
    const values = formValues(event);
    const result = await run(() => api(`/inventory/suppliers/${supplier.id}`, {
      method: 'PATCH',
      body: { name: values.name, contact: values.contact, email: values.email, phone: values.phone, address: values.address, active: values.active === 'true' },
    }), 'Supplier updated');
    if (result) { await detail.reload(); void onChanged(); }
  }

  return (
    <Drawer title={supplier.name} onClose={onClose}>
      <p className="faint">Created {dateTime(supplier.createdAt)} · reference {supplier.externalReference ?? '—'}</p>
      <Card title="Details">
        <form onSubmit={save}>
          <fieldset disabled={busy || !canManage} className="form-grid">
            <Field label="Name" wide><input name="name" defaultValue={supplier.name} required /></Field>
            <Field label="Contact person"><input name="contact" defaultValue={supplier.contact ?? ''} /></Field>
            <Field label="Email"><input name="email" type="email" defaultValue={supplier.email ?? ''} /></Field>
            <Field label="Phone"><input name="phone" defaultValue={supplier.phone ?? ''} /></Field>
            <Field label="Status"><select name="active" defaultValue={String(supplier.active)}><option value="true">Active</option><option value="false">Inactive (no new orders)</option></select></Field>
            <Field label="Address" wide><input name="address" defaultValue={supplier.address ?? ''} /></Field>
          </fieldset>
          {canManage && <div className="form-actions"><button className="primary" disabled={busy}>Save</button></div>}
        </form>
      </Card>
      <Card className="flush" title="Products from this supplier">
        {detail.data.products.length === 0 ? <Empty>No linked products. Link them on the product page.</Empty> : (
          <table>
            <thead><tr><th>Product</th><th>EAN</th><th className="num">Stock</th><th className="num">Buy-in</th></tr></thead>
            <tbody>{detail.data.products.map((product) => (
              <tr key={product.id}><td>{product.name}</td><td className="mono">{product.ean}</td><td className="num">{product.stockQuantity}</td><td className="num">{money(product.pricing.buyInPriceMinor, product.pricing.currency)}</td></tr>
            ))}</tbody>
          </table>
        )}
      </Card>
    </Drawer>
  );
}
