import { useState } from 'react';
import { api, hasPermission } from '../lib/api.js';
import { Badge, Card, Drawer, Empty, Field, PageHeader, formValues, useAction, useLoader } from '../lib/ui.jsx';

export default function LocationsPage({ user }) {
  const locations = useLoader(() => api('/inventory/locations').then((data) => data.items));
  const [selected, setSelected] = useState(null);
  const [run, busy] = useAction();
  const canManage = hasPermission(user, 'inventory.products.manage');

  async function create(event) {
    const form = event.currentTarget;
    const values = formValues(event);
    const result = await run(() => api('/inventory/locations', {
      method: 'POST',
      body: { code: values.code, name: values.name, ...(values.description ? { description: values.description } : {}) },
    }), (data) => `Location ${data.location.code} created`);
    if (result?.location) { form.reset(); void locations.reload(); }
  }

  return (
    <>
      <PageHeader eyebrow="Inventory" title="Shelf & storage locations" />
      <div className="split">
        <Card className="flush" title="Locations">
          {(locations.data ?? []).length === 0 ? <Empty>{locations.loading ? 'Loading…' : 'No locations yet.'}</Empty> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Code</th><th>Name</th><th>Description</th><th>Status</th></tr></thead>
                <tbody>{locations.data.map((location) => (
                  <tr key={location.id} className={`clickable ${location.active ? '' : 'inactive'}`} onClick={() => setSelected(location)}>
                    <td className="mono"><strong>{location.code}</strong></td>
                    <td>{location.name}</td>
                    <td className="muted">{location.description || '—'}</td>
                    <td>{location.active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </Card>
        {canManage && (
          <Card title="New location">
            <form onSubmit={create}>
              <fieldset disabled={busy} className="form-grid">
                <Field label="Code" hint="Unique, e.g. A-01 or WH-3"><input name="code" required maxLength={80} /></Field>
                <Field label="Name"><input name="name" required maxLength={200} placeholder="Aisle 1, top shelf" /></Field>
                <Field label="Description" wide><input name="description" maxLength={1000} /></Field>
              </fieldset>
              <div className="form-actions"><button className="primary" disabled={busy}>Create location</button></div>
            </form>
          </Card>
        )}
      </div>
      {selected && <LocationDrawer location={selected} canManage={canManage} onClose={() => setSelected(null)} onChanged={async () => { const items = await locations.reload(); setSelected(items?.find(({ id }) => id === selected.id) ?? null); }} />}
    </>
  );
}

function LocationDrawer({ location, canManage, onClose, onChanged }) {
  const products = useLoader(() => api('/inventory/products', { query: { locationId: location.id, limit: 100 } }).then((data) => data.items), [location.id]);
  const [run, busy] = useAction();

  async function save(event) {
    const values = formValues(event);
    const result = await run(() => api(`/inventory/locations/${location.id}`, {
      method: 'PATCH', body: { name: values.name, description: values.description, active: values.active === 'true' },
    }), 'Location updated');
    if (result) void onChanged();
  }

  return (
    <Drawer title={`${location.code} · ${location.name}`} onClose={onClose}>
      {canManage && (
        <Card title="Details">
          <form onSubmit={save} key={location.updatedAt}>
            <fieldset disabled={busy} className="form-grid">
              <Field label="Name"><input name="name" defaultValue={location.name} required /></Field>
              <Field label="Status"><select name="active" defaultValue={String(location.active)}><option value="true">Active</option><option value="false">Inactive</option></select></Field>
              <Field label="Description" wide><input name="description" defaultValue={location.description ?? ''} /></Field>
            </fieldset>
            <div className="form-actions"><button className="primary" disabled={busy}>Save</button></div>
          </form>
        </Card>
      )}
      <Card className="flush" title="Products stored here">
        {(products.data ?? []).length === 0 ? <Empty>No products assigned. Assign them on the product page.</Empty> : (
          <table>
            <thead><tr><th>Product</th><th>EAN</th><th className="num">Stock (all locations)</th></tr></thead>
            <tbody>{products.data.map((product) => <tr key={product.id}><td>{product.name}</td><td className="mono">{product.ean}</td><td className="num">{product.stockQuantity}</td></tr>)}</tbody>
          </table>
        )}
      </Card>
    </Drawer>
  );
}
