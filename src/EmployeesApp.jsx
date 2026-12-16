import { useState } from 'react';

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
  if (!response.ok) {
    const reason = payload.error ?? payload.message ?? `${response.status} ${response.statusText}`;
    throw new Error(typeof reason === 'string' ? reason : JSON.stringify(reason));
  }
  return payload.data ?? payload;
}

function EmployeesApp() {
  const [user, setUser] = useState(null);
  const [employees, setEmployees] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [message, setMessage] = useState('Log in with a seeded employee account.');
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

  async function login(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const result = await run(() => api('/login', {
      method: 'POST',
      body: { username: form.get('username'), password: form.get('password') },
    }));
    if (result?.user) {
      setUser(result.user);
      await run(async () => {
        const [employeeRows, logs] = await Promise.all([
          canManageEmployees(result.user) ? api('/employees') : Promise.resolve([]),
          result.user.role === 'Database Administrator' ? api('/audit-logs') : Promise.resolve([]),
        ]);
        setEmployees(employeeRows);
        setAuditLogs(logs);
        return result;
      });
    }
  }

  async function logout() {
    await run(() => api('/logout', { method: 'POST' }));
    setUser(null);
    setEmployees([]);
    setAuditLogs([]);
  }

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
        <p role="status">{message}</p>
      </header>

      {!user ? (
        <section>
          <h2>Log in</h2>
          <form onSubmit={login}>
            <label>Username <input name="username" autoComplete="username" required /></label>{' '}
            <label>Password <input name="password" type="password" autoComplete="current-password" required /></label>{' '}
            <button disabled={busy}>Log in</button>
          </form>
          <p>In the in-memory demo (<code>npm run dev:employees</code>), use password <code>pass123</code> with <code>admin1</code>, <code>manager1</code>, <code>warehouse1</code>, <code>cashier1</code>, or <code>support1</code>. Demo changes reset when the server restarts. To use PostgreSQL instead, start the databases and run <code>npm run seed</code>.</p>
        </section>
      ) : (
        <>
          <section>
            <h2>Current session</h2>
            <p>{user.username} — {user.role} — employee {user.employeeId}</p>
            <button type="button" onClick={logout} disabled={busy}>Log out</button>
          </section>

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
                <thead><tr><th>Time</th><th>User</th><th>Action</th><th>Module</th><th>Success</th><th>Details</th></tr></thead>
                <tbody>{auditLogs.map((entry) => (
                  <tr key={entry.id}>
                    <td>{new Date(entry.created_at).toLocaleString()}</td>
                    <td>{entry.username ?? '—'}</td>
                    <td>{entry.action}</td>
                    <td>{entry.target_module}</td>
                    <td>{String(entry.success)}</td>
                    <td><code>{JSON.stringify(entry.details)}</code></td>
                  </tr>
                ))}</tbody>
              </table>
            </section>
          )}
        </>
      )}
    </main>
  );
}

function canManageEmployees(user) {
  return user.role === 'Database Administrator' || user.role === 'Sales Manager';
}

export default EmployeesApp;
