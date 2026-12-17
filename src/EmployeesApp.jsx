import { useEffect, useState } from 'react';
import { notifySessionExpired } from './auth/session-events.js';

const roles = [
  'Database Administrator',
  'Customer Support',
  'Sales Manager',
  'Warehouse employee',
  'Cashier',
];

async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(`/api/employees${path}`, {
    method,
    credentials: 'same-origin',
    ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401) notifySessionExpired();
  if (!response.ok) {
    const reason = payload.error ?? payload.message ?? `${response.status} ${response.statusText}`;
    throw new Error(typeof reason === 'string' ? reason : JSON.stringify(reason));
  }
  return payload.data ?? payload;
}

function EmployeesApp({ user }) {
  const [employees, setEmployees] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action) {
    setBusy(true);
    setMessage('Working…');
    try {
      const result = await action();
      setMessage('Ready.');
      return result;
    } catch (error) {
      setMessage(error.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    setBusy(true);
    Promise.all([
      canManageEmployees(user) ? api('/employees') : Promise.resolve([]),
      user.role === 'Database Administrator' ? api('/audit-logs') : Promise.resolve([]),
    ]).then(([employeeRows, logs]) => {
      if (!active) return;
      setEmployees(employeeRows);
      setAuditLogs(logs);
      setMessage('Ready.');
    }).catch((error) => {
      if (active) setMessage(error.message);
    }).finally(() => {
      if (active) setBusy(false);
    });
    return () => { active = false; };
  }, [user]);

  async function refreshEmployees() {
    const rows = await api('/employees');
    setEmployees(rows);
    return rows;
  }

  async function createEmployee(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const result = await run(() => api('/employees', {
      method: 'POST',
      body: {
        firstName: form.get('firstName'),
        lastName: form.get('lastName'),
        email: form.get('email'),
        username: form.get('username'),
        password: form.get('password'),
        role: form.get('role'),
      },
    }));
    if (result) {
      formElement.reset();
      await run(refreshEmployees);
    }
  }

  async function refreshAuditLogs() {
    const rows = await api('/audit-logs');
    setAuditLogs(rows);
    return rows;
  }

  return (
    <main>
      <header>
        <h1>Employees module</h1>
        <p>{user.username} — {user.role} — employee {user.employeeId}</p>
        <p role="status">{message}</p>
      </header>

      {canManageEmployees(user) ? (
            <section>
              <h2>Employees</h2>
              <button type="button" onClick={() => run(refreshEmployees)} disabled={busy}>Refresh list</button>
              <table>
                <thead><tr><th>ID</th><th>Name</th><th>Email</th><th>Username</th><th>Role</th><th>Active</th></tr></thead>
                <tbody>{employees.map((employee) => (
                  <tr key={employee.employee_id}>
                    <td>{employee.employee_id}</td>
                    <td>{employee.first_name} {employee.last_name}</td>
                    <td>{employee.email}</td>
                    <td>{employee.username}</td>
                    <td>{employee.role}</td>
                    <td>{String(employee.is_active)}</td>
                  </tr>
                ))}</tbody>
              </table>

              <h3>Create employee account</h3>
              <form onSubmit={createEmployee}>
                <fieldset disabled={busy}>
                  <label>First name <input name="firstName" required /></label>{' '}
                  <label>Last name <input name="lastName" required /></label>{' '}
                  <label>Email <input name="email" type="email" required /></label>{' '}
                  <label>Username <input name="username" required /></label>{' '}
                  <label>Initial password <input name="password" type="password" minLength="8" required /></label>{' '}
                  <label>Role <select name="role" defaultValue="Cashier">{roles.map((role) => <option key={role}>{role}</option>)}</select></label>{' '}
                  <button>Create employee</button>
                </fieldset>
              </form>
            </section>
          ) : (
            <p>Your role can sign in, but cannot list or create employee accounts.</p>
          )}

          {user.role === 'Database Administrator' && (
            <section>
              <h2>Audit log</h2>
              <button type="button" onClick={() => run(refreshAuditLogs)} disabled={busy}>Refresh audit log</button>
              <table>
                <thead><tr><th>Time</th><th>User</th><th>Action</th><th>Success</th></tr></thead>
                <tbody>{auditLogs.map((entry) => (
                  <tr key={`${entry.created_at}-${entry.action}`}>
                    <td>{new Date(entry.created_at).toLocaleString()}</td>
                    <td>{entry.username ?? entry.actor_user_id ?? '—'}</td>
                    <td>{entry.action}</td>
                    <td>{String(entry.success)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </section>
          )}
    </main>
  );
}

function canManageEmployees(user) {
  return user.role === 'Database Administrator' || user.role === 'Sales Manager';
}

export default EmployeesApp;
