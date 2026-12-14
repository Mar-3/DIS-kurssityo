import type { Permission } from "../types/identifiers.js";

/** Shared factory keeps module-owned permission names consistently typed. */
export function definePermission(value: string): Permission {
  if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_-]*)+$/.test(value)) {
    throw new TypeError(`Invalid permission key: ${value}`);
  }
  return value as Permission;
}
