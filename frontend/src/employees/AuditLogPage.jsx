import { useState } from 'react';
import { api, dateTime } from '../lib/api.js';
import { Badge, Card, Empty, PageHeader, useLoader } from '../lib/ui.jsx';

export default function AuditLogPage() {
  const log = useLoader(() => api('/employees/audit-logs'));
  const [failedOnly, setFailedOnly] = useState(false);
  const rows = (log.data ?? []).filter((entry) => !failedOnly || !entry.success);

  return (
    <>
      <PageHeader eyebrow="Employees" title="Audit log">
        <label className="checkbox"><input type="checkbox" checked={failedOnly} onChange={(event) => setFailedOnly(event.target.checked)} /> Failures only</label>
        <button type="button" onClick={log.reload}>Refresh</button>
      </PageHeader>
      <Card className="flush" title="Latest 100 events">
        {rows.length === 0 ? <Empty>{log.loading ? 'Loading…' : 'No audit events.'}</Empty> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Time</th><th>Action</th><th>User</th><th>Resource</th><th>Result</th></tr></thead>
              <tbody>{rows.map((entry, index) => (
                <tr key={`${entry.created_at}-${index}`}>
                  <td className="nowrap">{dateTime(entry.created_at)}</td>
                  <td className="mono">{entry.action}</td>
                  <td>{entry.username ?? entry.actor_user_id ?? '—'}</td>
                  <td>{entry.resource_type ? `${entry.resource_type} ${entry.resource_id}` : '—'}</td>
                  <td>{entry.success ? <Badge tone="success">Success</Badge> : <Badge tone="danger">Failed</Badge>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
