import { useState } from 'react';
import { api, dateTime, money } from '../lib/api.js';
import { Card, Drawer, Empty, Field, PageHeader, Stat, StatusBadge, Tabs, useLoader } from '../lib/ui.jsx';

/** All receipts for billing, separated by purchase type: buys to the warehouse and customer purchases. */
export default function BillingPage() {
  const [type, setType] = useState('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const query = {
    type,
    limit: 100,
    since: since ? new Date(`${since}T00:00:00`).toISOString() : undefined,
    until: until ? new Date(`${until}T23:59:59.999`).toISOString() : undefined,
  };
  const receipts = useLoader(() => api('/inventory/receipts', { query }).then((data) => data.items), [type, since, until]);
  const [selected, setSelected] = useState(null);
  const rows = receipts.data ?? [];
  const sum = (kind) => rows.filter((receipt) => receipt.type === kind).reduce((total, receipt) => total + (receipt.totalMinor ?? 0), 0);

  return (
    <>
      <PageHeader eyebrow="Inventory" title="Receipts & billing">
        <button type="button" onClick={receipts.reload}>Refresh</button>
      </PageHeader>
      <div className="stats">
        <Stat label="Bought to warehouse" value={money(sum('supplier_purchase'))} />
        <Stat label="Customer purchases" value={money(sum('customer_purchase'))} tone="success" />
        <Stat label="Receipts" value={rows.length} />
      </div>
      <Tabs active={type} onChange={setType} tabs={[
        { id: '', label: 'All receipts' },
        { id: 'supplier_purchase', label: 'Buy to warehouse' },
        { id: 'customer_purchase', label: 'Customer purchases' },
      ]} />
      <Card className="flush" title="Receipts" actions={(
        <div className="row">
          <Field label="From"><input type="date" value={since} onChange={(event) => setSince(event.target.value)} /></Field>
          <Field label="To"><input type="date" value={until} onChange={(event) => setUntil(event.target.value)} /></Field>
        </div>
      )}>
        {rows.length === 0 ? <Empty>{receipts.loading ? 'Loading…' : 'No receipts for this filter.'}</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th>Counterparty</th><th className="num">Lines</th><th className="num">Total</th></tr></thead>
              <tbody>{rows.map((receipt) => (
                <tr key={`${receipt.type}-${receipt.id}`} className="clickable" onClick={() => setSelected(receipt)}>
                  <td className="nowrap">{dateTime(receipt.occurredAt)}</td>
                  <td><StatusBadge status={receipt.type} /></td>
                  <td className="mono">{receipt.reference ?? `#${receipt.id.slice(0, 8)}`}</td>
                  <td>{receipt.counterparty?.name ?? receipt.counterparty?.id ?? '—'}</td>
                  <td className="num">{receipt.lines.length}</td>
                  <td className="num">{money(receipt.totalMinor, receipt.currency)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Card>
      {selected && <ReceiptDrawer summary={selected} onClose={() => setSelected(null)} />}
    </>
  );
}

function ReceiptDrawer({ summary, onClose }) {
  const detail = useLoader(() => api(`/inventory/receipts/${summary.type}/${summary.id}`).then((data) => data.receipt), [summary.id]);
  const receipt = detail.data ?? summary;
  return (
    <Drawer title={receipt.type === 'supplier_purchase' ? 'Warehouse purchase' : 'Customer purchase'} onClose={onClose}>
      <dl className="details">
        <dt>Type</dt><dd><StatusBadge status={receipt.type} /></dd>
        <dt>Date</dt><dd>{dateTime(receipt.occurredAt)}</dd>
        <dt>Reference</dt><dd className="mono">{receipt.reference ?? receipt.id}</dd>
        <dt>{receipt.type === 'supplier_purchase' ? 'Supplier' : 'Customer'}</dt><dd>{receipt.counterparty?.name ?? receipt.counterparty?.id ?? '—'}</dd>
      </dl>
      <Card className="flush" title="Lines">
        <table>
          <thead><tr><th>Product</th><th>EAN</th><th className="num">Qty</th><th className="num">Unit</th><th className="num">Total</th></tr></thead>
          <tbody>{receipt.lines.map((line, index) => (
            <tr key={index}><td>{line.productName}</td><td className="mono">{line.ean ?? '—'}</td><td className="num">{line.quantity}</td><td className="num">{money(line.unitPriceMinor, receipt.currency)}</td><td className="num">{money((line.unitPriceMinor ?? 0) * line.quantity, receipt.currency)}</td></tr>
          ))}</tbody>
        </table>
      </Card>
      <p>Total <strong>{money(receipt.totalMinor, receipt.currency)}</strong></p>
    </Drawer>
  );
}
