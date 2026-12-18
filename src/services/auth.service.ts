import { Injectable, OnModuleInit } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import * as jwt from 'jsonwebtoken';
import { db } from '../db';
import { orders, passwordResetTokens, serviceOrders, users } from '../db/schema';
import { and, desc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { buildIndonesianPhoneVariants, formatPhonePlus62, normalizeIndonesianPhone } from '../common/phone.helper';

const JWT_SECRET = process.env.JWT_SECRET || 'opencode-secret';
const SALT_ROUNDS = 10;

export interface JwtPayload {
  sub: string;
  email: string;
  role: 'customer' | 'seller';
}

@Injectable()
export class AuthService implements OnModuleInit {
  onModuleInit() {
    void this.backfillLegacyOrderAndServiceCustomers().catch((err) => {
      console.warn('[auth] Legacy customer backfill failed:', err);
    });
  }

  /**
   * Idempotent startup backfill:
   * - Menautkan order lama yang customerId-nya masih NULL (jika punya nomor HP/email) ke tabel users.
   * - Memastikan nomor HP dari riwayat service lama juga tercatat di users tanpa duplikat.
   */
  async backfillLegacyOrderAndServiceCustomers(): Promise<{ linkedOrders: number; syncedServices: number }> {
    let linkedOrders = 0;
    let syncedServices = 0;

    const unlinkedOrders = await db.select({
      id: orders.id,
      shippingAddress: orders.shippingAddress,
    })
      .from(orders)
      .where(isNull(orders.customerId));

    for (const row of unlinkedOrders) {
      const addr = (row.shippingAddress || {}) as Record<string, unknown>;
      const rawPhone = String(addr.phone || '').trim();
      const rawEmail = String(addr.email || '').trim().toLowerCase();
      const rawName = String(addr.recipientName || addr.name || '').trim() || 'Pelanggan';
      const normalizedPhone = formatPhonePlus62(rawPhone);
      if (!normalizedPhone && !rawEmail) continue;

      const customer = await this.upsertGuestCustomer({
        name: rawName,
        email: rawEmail || undefined,
        phone: normalizedPhone || undefined,
        defaultPassword: '12345678',
      });
      if (customer?.id) {
        await db.update(orders)
          .set({ customerId: customer.id, updatedAt: new Date() })
          .where(and(eq(orders.id, row.id), isNull(orders.customerId)));
        linkedOrders++;
      }
    }

    const legacyServices = await db.select({
      customerName: serviceOrders.customerName,
      customerPhone: serviceOrders.customerPhone,
    })
      .from(serviceOrders)
      .orderBy(desc(serviceOrders.createdAt));

    const seenPhones = new Set<string>();
    for (const svc of legacyServices) {
      const normalizedPhone = formatPhonePlus62(svc.customerPhone);
      if (!normalizedPhone || seenPhones.has(normalizedPhone)) continue;
      seenPhones.add(normalizedPhone);

      const cleanName = String(svc.customerName || '').trim() || 'Pelanggan';
      await this.upsertGuestCustomer({
        name: cleanName,
        phone: normalizedPhone,
        defaultPassword: '12345678',
      });
      syncedServices++;
    }

    if (linkedOrders > 0) {
      console.log(`[auth] Backfill linked ${linkedOrders} legacy order(s) and checked ${syncedServices} unique service phone(s).`);
    }
    return { linkedOrders, syncedServices };
  }
  async register(data: { email: string; password: string; name: string; phone?: string }) {
    const existing = await db.select({ id: users.id })
      .from(users)
      .where(eq(users.email, data.email.toLowerCase()))
      .limit(1);

    if (existing.length > 0) {
      return { error: 'Email already registered.' };
    }

    const hash = await bcrypt.hash(data.password, SALT_ROUNDS);
    const normalizedPhone = normalizeIndonesianPhone(data.phone);
    const [user] = await db.insert(users).values({
      email: data.email.toLowerCase(),
      passwordHash: hash,
      name: data.name,
      phone: normalizedPhone,
      role: 'customer',
      customerType: 'member',
    }).returning();

    return { user };
  }

  /** Find existing customer by email/phone or create a guest customer record so all orders appear in Admin Customer */
  async upsertGuestCustomer(data: { name: string; email?: string; phone?: string; defaultPassword?: string }) {
    const cleanEmail = (data.email || '').trim().toLowerCase();
    const cleanPhone = normalizeIndonesianPhone(data.phone) || '';
    const cleanName = (data.name || '').trim() || 'Pelanggan';

    if (cleanEmail) {
      const [byEmail] = await db.select()
        .from(users)
        .where(eq(users.email, cleanEmail))
        .limit(1);
      if (byEmail) return byEmail;
    }

    if (cleanPhone) {
      const phoneVariants = buildIndonesianPhoneVariants(cleanPhone);
      const [byPhone] = await db.select()
        .from(users)
        .where(phoneVariants.length > 1 ? inArray(users.phone, phoneVariants) : eq(users.phone, cleanPhone))
        .limit(1);
      if (byPhone) return byPhone;
    }

    const digits = cleanPhone.replace(/[^0-9]/g, '');
    const guestEmail = cleanEmail || `guest-${digits || uuidv4().slice(0, 8)}-${uuidv4().slice(0, 4)}@guest.local`;
    const rawPassword = data.defaultPassword && data.defaultPassword.length > 0 ? data.defaultPassword : uuidv4();
    const hash = await bcrypt.hash(rawPassword, SALT_ROUNDS);

    const [created] = await db.insert(users).values({
      email: guestEmail,
      passwordHash: hash,
      name: cleanName,
      phone: cleanPhone || null,
      role: 'customer',
      customerType: 'guest',
    }).returning();

    return created;
  }

  async login(identifier: string, password: string) {
    const cleanIdentifier = (identifier || '').trim();
    const phoneVariants = !cleanIdentifier.includes('@')
      ? buildIndonesianPhoneVariants(cleanIdentifier)
      : [];
    const whereClause = phoneVariants.length > 0
      ? or(inArray(users.phone, phoneVariants), eq(users.email, cleanIdentifier.toLowerCase()))
      : eq(users.email, cleanIdentifier.toLowerCase());

    const [user] = await db.select()
      .from(users)
      .where(whereClause)
      .limit(1);

    if (!user) return { error: 'Email / No. WhatsApp atau kata sandi salah.' };

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) return { error: 'Email / No. WhatsApp atau kata sandi salah.' };

    const token = this.signToken(user);
    return { user, token };
  }

  async updateProfile(userId: string, data: { name: string; email: string; phone?: string }) {
    const cleanName = (data.name || '').trim();
    const cleanEmail = (data.email || '').trim().toLowerCase();
    if (!cleanName || !cleanEmail) {
      return { error: 'Nama dan email wajib diisi.' };
    }

    const existing = await db.select({ id: users.id })
      .from(users)
      .where(and(eq(users.email, cleanEmail), ne(users.id, userId)))
      .limit(1);

    if (existing.length > 0) {
      return { error: 'Email sudah digunakan oleh akun lain.' };
    }

    const normalizedPhone = normalizeIndonesianPhone(data.phone);
    const [updated] = await db.update(users)
      .set({
        name: cleanName,
        email: cleanEmail,
        phone: normalizedPhone,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId))
      .returning();

    if (!updated) return { error: 'Akun tidak ditemukan.' };
    return { user: updated };
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    const [user] = await db.select()
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user) return { error: 'Akun tidak ditemukan.' };

    const valid = await bcrypt.compare(currentPassword || '', user.passwordHash);
    if (!valid) return { error: 'Kata sandi saat ini tidak sesuai.' };

    if (!newPassword || newPassword.length < 8) {
      return { error: 'Kata sandi baru minimal 8 karakter.' };
    }

    const hash = await bcrypt.hash(newPassword, SALT_ROUNDS);
    await db.update(users)
      .set({ passwordHash: hash, updatedAt: new Date() })
      .where(eq(users.id, userId));

    return { success: true };
  }

  signToken(user: { id: string; email: string; role: 'customer' | 'seller' }) {
    const payload: JwtPayload = { sub: user.id, email: user.email, role: user.role };
    return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
  }

  verifyToken(token: string): JwtPayload | null {
    try {
      return jwt.verify(token, JWT_SECRET) as JwtPayload;
    } catch {
      return null;
    }
  }

  async createResetToken(email: string) {
    const [user] = await db.select({ id: users.id })
      .from(users)
      .where(eq(users.email, email.toLowerCase()))
      .limit(1);

    if (!user) return null;

    const token = uuidv4();
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    await db.insert(passwordResetTokens).values({
      userId: user.id,
      token,
      expiresAt,
    });

    return token;
  }

  async resetPassword(token: string, newPassword: string) {
    const [record] = await db.select()
      .from(passwordResetTokens)
      .where(eq(passwordResetTokens.token, token))
      .limit(1);

    if (!record || record.expiresAt < new Date()) {
      return { error: 'Invalid or expired reset token.' };
    }

    const hash = await bcrypt.hash(newPassword, SALT_ROUNDS);
    await db.update(users)
      .set({ passwordHash: hash, updatedAt: new Date() })
      .where(eq(users.id, record.userId));

    await db.delete(passwordResetTokens)
      .where(eq(passwordResetTokens.token, token));

    return { success: true };
  }

  async getUserById(id: string) {
    const [user] = await db.select()
      .from(users)
      .where(eq(users.id, id))
      .limit(1);
    return user || null;
  }

  async getUserCount() {
    const result = await db.select({ id: users.id }).from(users).limit(1);
    return result.length;
  }

  async hasRegisteredAccount(email: string): Promise<boolean> {
    const normalized = String(email || '').trim().toLowerCase();
    if (!normalized || !normalized.includes('@')) return false;

    const [user] = await db.select({ id: users.id, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.email, normalized))
      .limit(1);

    return !!(user && user.passwordHash && String(user.passwordHash).trim().length > 0);
  }
}
