import { Injectable, Optional } from '@nestjs/common';
import { db } from '../db';
import { settings, bankAccounts, taxRates, currencies, shippingMethods } from '../db/schema';
import { eq, sql } from 'drizzle-orm';
import { RedisService } from './redis.service';

const SETTINGS_CACHE_TTL_SEC = 600;
const SETTINGS_KEY_PREFIX = 'settings:';

@Injectable()
export class SettingsService {
  constructor(@Optional() private readonly redisService?: RedisService) {}

  async get(key: string): Promise<string | null> {
    if (this.redisService?.isConnected()) {
      const cached = await this.redisService.get(`${SETTINGS_KEY_PREFIX}${key}`);
      if (cached !== null) {
        return cached === '__NULL__' ? null : cached;
      }
    }

    const [row] = await db.select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, key))
      .limit(1);
    const val = row?.value ?? null;
    if (this.redisService?.isConnected()) {
      await this.redisService.set(`${SETTINGS_KEY_PREFIX}${key}`, val === null ? '__NULL__' : val, SETTINGS_CACHE_TTL_SEC);
    }
    return val;
  }

  async getMany(keys: string[]): Promise<Record<string, string | null>> {
    if (keys.length === 0) return {};

    if (this.redisService?.isConnected()) {
      const cachedList = await this.redisService.mget(keys.map((k) => `${SETTINGS_KEY_PREFIX}${k}`));
      if (cachedList && cachedList.every((v) => v !== null)) {
        const map: Record<string, string | null> = {};
        for (let i = 0; i < keys.length; i++) {
          const val = cachedList[i];
          map[keys[i]] = val === '__NULL__' ? null : val;
        }
        return map;
      }
    }

    const rows = await db.select().from(settings);
    const map: Record<string, string | null> = {};
    for (const k of keys) map[k] = null;
    for (const row of rows) {
      if (keys.includes(row.key)) map[row.key] = row.value;
    }

    if (this.redisService?.isConnected()) {
      await Promise.all(
        keys.map((k) =>
          this.redisService!.set(
            `${SETTINGS_KEY_PREFIX}${k}`,
            map[k] === null ? '__NULL__' : String(map[k]),
            SETTINGS_CACHE_TTL_SEC,
          ),
        ),
      );
    }
    return map;
  }

  async set(key: string, value: string) {
    await db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value },
      });
    if (this.redisService?.isConnected()) {
      await this.redisService.set(`${SETTINGS_KEY_PREFIX}${key}`, value, SETTINGS_CACHE_TTL_SEC);
      if (key === 'auto_hide_out_of_stock') {
        await this.redisService.delByPrefix('sitemap:xml:');
      }
    }
  }

  async setMany(pairs: Record<string, string>) {
    const entries = Object.entries(pairs).map(([key, value]) => ({ key, value }));
    if (entries.length === 0) return;
    await db
      .insert(settings)
      .values(entries)
      .onConflictDoUpdate({
        target: settings.key,
        set: { value: sql`excluded.value` },
      });
    if (this.redisService?.isConnected()) {
      await Promise.all(
        entries.map((e) =>
          this.redisService!.set(`${SETTINGS_KEY_PREFIX}${e.key}`, e.value, SETTINGS_CACHE_TTL_SEC),
        ),
      );
      if ('auto_hide_out_of_stock' in pairs) {
        await this.redisService.delByPrefix('sitemap:xml:');
      }
    }
  }

  // Bank accounts
  async getBankAccounts() {
    return db.select().from(bankAccounts).orderBy(bankAccounts.sortOrder);
  }

  async addBankAccount(data: { bankName: string; accountNumber: string; accountHolder: string; logoUrl?: string | null }) {
    await db.insert(bankAccounts).values(data);
  }

  async toggleBankAccount(id: string) {
    const [row] = await db.select().from(bankAccounts).where(eq(bankAccounts.id, id)).limit(1);
    if (row) {
      await db.update(bankAccounts).set({ isActive: !row.isActive }).where(eq(bankAccounts.id, id));
    }
  }

  async deleteBankAccount(id: string) {
    await db.delete(bankAccounts).where(eq(bankAccounts.id, id));
  }

  async editBankAccount(id: string, data: { bankName: string; accountNumber: string; accountHolder: string; logoUrl?: string | null }) {
    await db.update(bankAccounts).set(data).where(eq(bankAccounts.id, id));
  }

  // Tax rates
  async getTaxRates() {
    return db.select().from(taxRates);
  }

  async addTaxRate(data: { name: string; rate: string; applyTo: 'subtotal' | 'subtotal_shipping' }) {
    await db.insert(taxRates).values(data);
  }

  async toggleTaxRate(id: string) {
    const [row] = await db.select().from(taxRates).where(eq(taxRates.id, id)).limit(1);
    if (row) {
      await db.update(taxRates).set({ isActive: !row.isActive }).where(eq(taxRates.id, id));
    }
  }

  async deleteTaxRate(id: string) {
    await db.delete(taxRates).where(eq(taxRates.id, id));
  }

  async editTaxRate(id: string, data: { name: string; rate: string; applyTo: 'subtotal' | 'subtotal_shipping' }) {
    await db.update(taxRates).set(data).where(eq(taxRates.id, id));
  }

  // Currencies
  async getCurrencies() {
    return db.select().from(currencies);
  }

  async toggleCurrency(code: string) {
    const [row] = await db.select().from(currencies).where(eq(currencies.code, code)).limit(1);
    if (row && !row.isDefault) {
      await db.update(currencies).set({ isActive: !row.isActive }).where(eq(currencies.code, code));
    }
  }

  async updateExchangeRate(code: string, rate: string) {
    await db.update(currencies).set({ exchangeRate: rate }).where(eq(currencies.code, code));
  }

  // Shipping methods (custom)
  async getShippingMethods() {
    return db.select()
      .from(shippingMethods)
      .orderBy(shippingMethods.sortOrder);
  }

  async getActiveShippingMethods() {
    return db.select()
      .from(shippingMethods)
      .where(eq(shippingMethods.isActive, true))
      .orderBy(shippingMethods.sortOrder);
  }

  async addShippingMethod(data: { name: string; cost: number; description?: string | null }) {
    const [maxRow] = await db.select({ max: shippingMethods.sortOrder })
      .from(shippingMethods)
      .orderBy(shippingMethods.sortOrder)
      .limit(1)
      .execute();
    const nextSort = (Number(maxRow?.max) || 0) + 1;
    await db.insert(shippingMethods).values({ ...data, sortOrder: nextSort, isActive: true });
  }

  async editShippingMethod(id: string, data: { name: string; cost: number; description?: string | null }) {
    await db.update(shippingMethods).set(data).where(eq(shippingMethods.id, id));
  }

  async toggleShippingMethod(id: string) {
    const [row] = await db.select().from(shippingMethods).where(eq(shippingMethods.id, id)).limit(1);
    if (row) {
      await db.update(shippingMethods).set({ isActive: !row.isActive }).where(eq(shippingMethods.id, id));
    }
  }

  async deleteShippingMethod(id: string) {
    await db.delete(shippingMethods).where(eq(shippingMethods.id, id));
  }
}
