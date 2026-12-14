# Bean Counter — Backend API Conventions

This document is the shared endpoint contract template for Employees, Inventory, and Sales. Module teams own their resource schemas and business behavior; they use the same HTTP and error conventions.

## Common rules

- Module prefixes are `/api/employees`, `/api/inventory`, and `/api/sales`.
- Use lowercase plural resource paths, stable resource IDs, and standard HTTP semantics: `GET` reads, `POST` creates/actions, `PUT` replaces, `PATCH` partially updates, and `DELETE` removes or disables only when the module explicitly supports that action.
- Requests and responses use JSON. Set `Content-Type: application/json` for bodies. Malformed JSON is `400`; unsupported request media type is `415`; validation errors use `422` and a field-level `details` array.
- Successful responses use `{ "data": ... }`; optional non-resource information belongs in `meta`.
- Protected endpoints require a valid server-side session and declare their role or permission requirement. Public endpoints must be explicitly identified. Caller-provided identity or role values are never trusted.
- Use `201` for creation, `200` for reads/updates, `204` for success with no body, `401` for no valid session, `403` for insufficient access, `404` for missing routes/resources, `409` for state conflicts, and `500` for unexpected failures. `503` is reserved for a required dependency outage.
- Never return stack traces, SQL, internal exception messages, credentials, session tokens, or sensitive payment data.

## Error envelope

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "The request contains invalid fields.",
    "requestId": "req_01H...",
    "details": [{ "field": "fieldName", "issue": "Description of the validation issue." }]
  }
}
```

`code` is stable and machine-readable; `message` is safe for clients; `requestId` correlates the response to server logs. `details` is optional and contains only safe validation guidance.

## Endpoint documentation template

For every endpoint document:

1. **Purpose** — one sentence describing the resource operation.
2. **Method and path** — include path parameters and a sample path.
3. **Authentication** — public or session required; document role/permission key.
4. **Path/query parameters** — type, requiredness, format, bounds, and defaults.
5. **Request body** — JSON shape, field types, requiredness, constraints, and example; write “none” when absent.
6. **Responses** — status codes and JSON shape for success, including `Location` for creation when applicable.
7. **Errors** — possible shared error codes and when they occur.
8. **Examples** — a representative request/response without real personal data or secrets.

No API documentation generator is selected yet. A tool can be evaluated once module endpoints and schemas are available; the template and response envelopes remain the source conventions.
