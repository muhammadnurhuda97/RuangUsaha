import { Controller, Get, Post, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { SettingsService } from '../services/settings.service';
import { UploadService } from '../services/upload.service';
import { requireAdmin } from '../common/auth.helper';
import { INDONESIAN_BANKS, getBankLogoDataUri } from '../common/indonesian-banks';

@Controller('/admin/settings')
export class AdminSettingsBankController {
  constructor(
    private readonly authService: AuthService,
    private readonly settingsService: SettingsService,
    private readonly uploadService: UploadService,
  ) {}

  private async guardAdmin(req: FastifyRequest, res: FastifyReply) {
    return requireAdmin(req, res, this.authService);
  }

  @Get('/bank-accounts')
  async bankAccountsPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const rawAccounts = await this.settingsService.getBankAccounts();
    const bankAccounts = rawAccounts.map((b) => ({
      ...b,
      resolvedLogoUrl: b.logoUrl || getBankLogoDataUri(b.bankName),
    }));

    return res.view('admin/settings-bank-accounts.ejs', {
      pageTitle: 'Bank Accounts — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'settings',
      bankAccounts,
      indonesianBanks: INDONESIAN_BANKS,
    });
  }

  private async extractBankFields(req: FastifyRequest): Promise<{ fields: Record<string, string>; uploadedLogoUrl: string | null }> {
    const bodyObj = (req.body && typeof req.body === 'object') ? (req.body as Record<string, string>) : {};
    const hasBodyFields = Object.keys(bodyObj).length > 0;
    const contentType = String(req.headers?.['content-type'] || '').toLowerCase();
    if (!contentType.includes('multipart/form-data') && (hasBodyFields || typeof (req as any).parts !== 'function')) {
      return { fields: bodyObj, uploadedLogoUrl: null };
    }
    const parts = (req as any).parts();
    const fields: Record<string, string> = {};
    let uploadedLogoUrl: string | null = null;

    for await (const part of parts) {
      if (part.type === 'file' && part.fieldname === 'logo') {
        const buffer = await part.toBuffer();
        if (buffer && buffer.length > 0) {
          uploadedLogoUrl = await this.uploadService.uploadBuffer(buffer, 'bank-logos', part.mimetype || 'image/png');
        }
      } else if (part.type === 'file') {
        if (part.file && typeof part.file.resume === 'function') {
          part.file.resume();
        }
      } else if (part.type === 'field') {
        fields[part.fieldname] = String(part.value || '');
      }
    }
    return { fields, uploadedLogoUrl };
  }

  @Post('/bank-accounts')
  async addBankAccount(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const { fields, uploadedLogoUrl } = await this.extractBankFields(req);
    const { bankName, accountNumber, accountHolder } = fields;
    if (bankName && accountNumber && accountHolder) {
      const logoUrl = uploadedLogoUrl || getBankLogoDataUri(bankName);
      await this.settingsService.addBankAccount({ bankName, accountNumber, accountHolder, logoUrl });
    }
    return res.redirect('/admin/settings/bank-accounts', 302);
  }

  @Post('/bank-accounts/:id')
  async editBankAccount(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;

    const { fields, uploadedLogoUrl } = await this.extractBankFields(req);
    const { bankName, accountNumber, accountHolder } = fields;
    if (bankName && accountNumber && accountHolder) {
      const logoUrl = uploadedLogoUrl || getBankLogoDataUri(bankName);
      await this.settingsService.editBankAccount(id, { bankName, accountNumber, accountHolder, logoUrl });
    }
    return res.redirect('/admin/settings/bank-accounts', 302);
  }

  @Post('/bank-accounts/:id/toggle')
  async toggleBankAccount(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    await this.settingsService.toggleBankAccount(id);
    return res.redirect('/admin/settings/bank-accounts', 302);
  }

  @Post('/bank-accounts/:id/delete')
  async deleteBankAccount(@Param('id') id: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = await this.guardAdmin(req, res);
    if (!auth) return;
    await this.settingsService.deleteBankAccount(id);
    return res.redirect('/admin/settings/bank-accounts', 302);
  }
}
