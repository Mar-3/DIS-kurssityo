import { Fragment, useState } from 'react';
import { api } from '../lib/api.js';
import { Badge, Card, Drawer, Empty, Field, PageHeader, formValues, useAction, useLoader } from '../lib/ui.jsx';

const roles = ['Cashier', 'Warehouse employee', 'Sales Manager', 'Customer Support', 'Database Administrator'];

/** What each role can do, mirroring the backend's role-to-permission mapping. */
const roleAccess = {
  'Database Administrator': 'Everything: sales, inventory, employees, audit log',
  'Sales Manager': 'Sales, products and prices, supplier details (read-only), employee accounts',
  'Warehouse employee': 'All inventory: products, stock, suppliers, orders, receiving, billing',
  Cashier: 'Checkout and sales receipts',
  'Customer Support': 'Read-only: sales receipts, products, locations, suppliers',
};

const ADMINISTRATOR = 'Database Administrator';

export default function EmployeesPage({ user }) {
  const employees = useLoader(() => api('/employees/employees'));
  const [run, busy] = useAction();
  const [selected, setSelected] = useState(null);
  const isAdministrator = user.role === ADMINISTRATOR;
  // The server enforces the same rules; this only avoids offering what it would refuse.
  const grantableRoles = isAdministrator ? roles : roles.filter((role) => role !== ADMINISTRATOR);
  const canChange = (employee) => String(employee.employee_id) !== String(user.employeeId) && (isAdministrator || employee.role !== ADMINISTRATOR);

  async function create(event) {
    const form = event.currentTarget;
    const values = formValues(event);
    const result = await run(() => api('/employees/employees', { method: 'POST', body: values }), `Account ${values.username} created`);
    if (result) { form.reset(); void employees.reload(); }
  }

  return (
    <>
      <PageHeader eyebrow="Employees" title="Employees & accounts">
        <button type="button" onClick={employees.reload}>Refresh</button>
      </PageHeader>
      <div className="split">
        <Card className="flush" title="Employees">
          {(employees.data ?? []).length === 0 ? <Empty>{employees.loading ? 'Loading…' : 'No employees.'}</Empty> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>ID</th><th>Name</th><th>Username</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead>
                <tbody>{employees.data.map((employee) => (
                  <tr key={employee.employee_id} className={employee.is_active ? '' : 'inactive'}>
                    <td className="mono">{employee.employee_id}</td>
                    <td><strong>{employee.first_name} {employee.last_name}</strong></td>
                    <td className="mono">{employee.username}</td>
                    <td>{employee.email}</td>
                    <td>{employee.role}</td>
                    <td>{employee.is_active ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</td>
                    <td>{canChange(employee) && <button type="button" className="small" onClick={() => setSelected(employee)}>Edit</button>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </Card>
        <div className="stack">
          <Card title="New employee account">
            <form onSubmit={create}>
              <fieldset disabled={busy} className="form-grid">
                <Field label="First name"><input name="firstName" required /></Field>
                <Field label="Last name"><input name="lastName" required /></Field>
                <Field label="Email" wide><input name="email" type="email" required /></Field>
                <Field label="Username"><input name="username" required autoComplete="off" /></Field>
                <Field label="Initial password" hint="At least 8 characters"><input name="password" type="password" minLength={8} required autoComplete="new-password" /></Field>
                <Field label="Role" wide><select name="role" defaultValue="Cashier">{grantableRoles.map((role) => <option key={role}>{role}</option>)}</select></Field>
              </fieldset>
              <div className="form-actions"><button className="primary" disabled={busy}>Create account</button></div>
            </form>
          </Card>
          <Card title="Role access">
            <dl className="details">{roles.map((role) => <Fragment key={role}><dt>{role}</dt><dd>{roleAccess[role]}</dd></Fragment>)}</dl>
          </Card>
        </div>
      </div>
      {selected && <AccountDrawer employee={selected} roles={grantableRoles} onClose={() => setSelected(null)} onChanged={(employee) => { setSelected(employee); void employees.reload(); }} />}
    </>
  );
}

function AccountDrawer({ employee, roles: options, onClose, onChanged }) {
  const [run, busy] = useAction();
  async function change(body, message) {
    const result = await run(() => api(`/employees/employees/${employee.employee_id}`, { method: 'PATCH', body }), message);
    if (result?.employee) onChanged(result.employee);
  }
  return (
    <Drawer title={`${employee.first_name} ${employee.last_name} · ${employee.username}`} onClose={onClose}>
      <Card title="Role">
        <form key={employee.role} onSubmit={(event) => { const { role } = formValues(event); void change({ role }, `Role changed to ${role}`); }}>
          <fieldset disabled={busy} className="form-grid">
            <Field label="Role" wide><select name="role" defaultValue={employee.role}>{options.map((role) => <option key={role}>{role}</option>)}</select></Field>
          </fieldset>
          <div className="form-actions"><button className="primary" disabled={busy}>Save role</button></div>
        </form>
      </Card>
      <Card title="Account">
        <div className="stack">
          <p className="faint">{employee.is_active ? 'Disabling signs this person out and blocks sign-in. Their history is kept.' : 'This person cannot sign in.'}</p>
          {employee.is_active
            ? <button type="button" className="danger" disabled={busy} onClick={() => change({ active: false }, `${employee.username} disabled`)}>Disable account</button>
            : <button type="button" className="primary" disabled={busy} onClick={() => change({ active: true }, `${employee.username} enabled`)}>Enable account</button>}
        </div>
      </Card>
    </Drawer>
  );
}
