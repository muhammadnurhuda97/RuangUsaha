import { Injectable } from '@nestjs/common';
import { db } from '../db';
import { customerAddresses } from '../db/schema';
import { eq, and } from 'drizzle-orm';
import { normalizeIndonesianPhone } from '../common/phone.helper';

@Injectable()
export class AddressService {
  async listByUser(userId: string) {
    return db.select()
      .from(customerAddresses)
      .where(eq(customerAddresses.userId, userId))
      .orderBy(customerAddresses.createdAt);
  }

  async getById(id: string, userId: string) {
    const [addr] = await db.select()
      .from(customerAddresses)
      .where(and(eq(customerAddresses.id, id), eq(customerAddresses.userId, userId)))
      .limit(1);
    return addr || null;
  }

  async create(userId: string, data: {
    label: string;
    recipientName: string;
    phone: string;
    addressLine: string;
    city: string;
    province: string;
    postalCode: string;
    latitude?: string | null;
    longitude?: string | null;
    isDefault?: boolean;
  }) {
    // If setting as default, unset other defaults first
    if (data.isDefault) {
      await db.update(customerAddresses)
        .set({ isDefault: false })
        .where(eq(customerAddresses.userId, userId));
    }

    const [addr] = await db.insert(customerAddresses).values({
      userId,
      ...data,
      latitude: data.latitude && String(data.latitude).trim() ? String(data.latitude).trim() : null,
      longitude: data.longitude && String(data.longitude).trim() ? String(data.longitude).trim() : null,
      phone: normalizeIndonesianPhone(data.phone) || data.phone,
      isDefault: data.isDefault ?? false,
    }).returning();
    return addr;
  }

  async update(id: string, userId: string, data: {
    label?: string;
    recipientName?: string;
    phone?: string;
    addressLine?: string;
    city?: string;
    province?: string;
    postalCode?: string;
    latitude?: string | null;
    longitude?: string | null;
    isDefault?: boolean;
  }) {
    if (data.isDefault) {
      await db.update(customerAddresses)
        .set({ isDefault: false })
        .where(eq(customerAddresses.userId, userId));
    }

    const updateData: any = { ...data };
    if (data.phone !== undefined) {
      updateData.phone = normalizeIndonesianPhone(data.phone) || data.phone;
    }
    if (data.latitude !== undefined) {
      updateData.latitude = data.latitude && String(data.latitude).trim() ? String(data.latitude).trim() : null;
    }
    if (data.longitude !== undefined) {
      updateData.longitude = data.longitude && String(data.longitude).trim() ? String(data.longitude).trim() : null;
    }

    const [addr] = await db.update(customerAddresses)
      .set(updateData)
      .where(and(eq(customerAddresses.id, id), eq(customerAddresses.userId, userId)))
      .returning();
    return addr;
  }

  async delete(id: string, userId: string) {
    await db.delete(customerAddresses)
      .where(and(eq(customerAddresses.id, id), eq(customerAddresses.userId, userId)));
  }
}
