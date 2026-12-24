import {randomUUID} from 'node:crypto'

// Give isolated route tests active members without relying on public demo passwords.
export function memberPasswords() {
  return {op_lin:randomUUID(),dir_zhou:randomUUID(),owner_chen:randomUUID()}
}
