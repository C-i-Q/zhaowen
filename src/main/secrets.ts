import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Service, KeyStatus } from '../shared/types.ts'

type Protection = {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}
type RecordValue = { scope: string; key: string }

/** No key can be reused for an edited service address, even on the same host. */
export class Vault {
  #session = new Map<Service, RecordValue>()
  #storage: Protection
  #folder: string
  constructor(folder: string, protection: Protection) {
    this.#storage = protection
    this.#folder = folder
  }
  get secure() {
    try {
      return this.#storage.isEncryptionAvailable()
    } catch {
      return false
    }
  }
  #path(service: Service) {
    return join(this.#folder, `service-${service}.bin`)
  }
  clear(service: Service) {
    rmSync(this.#path(service), { force: true })
    this.#session.delete(service)
  }
  save(service: Service, scope: string, key: string): KeyStatus {
    if (!key.trim() || /\s/.test(key.trim()) || key.length > 8192) throw new Error('密钥格式无效。')
    const value = { scope, key: key.trim() }
    if (this.secure) {
      mkdirSync(this.#folder, { recursive: true })
      const target = this.#path(service),
        temporary = `${target}.${randomUUID()}.tmp`
      try {
        const data = this.#storage.encryptString(JSON.stringify(value))
        writeFileSync(temporary, data, { flag: 'wx', mode: 0o600 })
        renameSync(temporary, target)
        this.#session.delete(service)
        return 'encrypted'
      } finally {
        rmSync(temporary, { force: true })
      }
    }
    this.clear(service)
    this.#session.set(service, value)
    return 'memory'
  }
  #lookup(service: Service, scope: string): { status: KeyStatus; key?: string } {
    const memory = this.#session.get(service)
    if (memory?.scope === scope) return { status: 'memory', key: memory.key }
    const path = this.#path(service)
    if (!existsSync(path)) return { status: 'missing' }
    if (!this.secure) return { status: 'unavailable' }
    try {
      const data = JSON.parse(this.#storage.decryptString(readFileSync(path))) as RecordValue
      if (data.scope !== scope) return { status: 'missing' }
      if (typeof data.key === 'string' && data.key) return { status: 'encrypted', key: data.key }
    } catch {
      /* A different Windows user cannot unlock this data. */
    }
    return { status: 'unavailable' }
  }
  read(service: Service, scope: string) {
    return this.#lookup(service, scope).key
  }
  status(service: Service, scope: string) {
    return this.#lookup(service, scope).status
  }
}
