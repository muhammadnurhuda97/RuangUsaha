import { Controller, Get, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { SettingsService } from '../services/settings.service';
import { UploadService } from '../services/upload.service';
import { SessionService } from '../services/session.service';
import { getAuthFromRequest, requireAdmin, setAuthCookie } from '../common/auth.helper';
import { formatPhonePlus62 } from '../common/phone.helper';
import { i18nContext } from '../common/view.helper';

@Controller()
export class ProfileController {
  constructor(
    private readonly authService: AuthService,
    private readonly settingsService: SettingsService,
    private readonly uploadService: UploadService,
    private readonly sessionService: SessionService,
  ) {}

  private async handleProfileUpdate(userId: string, req: FastifyRequest, res: FastifyReply, basePath: string) {
    const parts = (req as any).parts();
    const fields: Record<string, string> = {};
    let avatarBuffer: Buffer | null = null;
    let avatarMime = '';

    for await (const part of parts) {
      if (part.type === 'file' && part.fieldname === 'avatar') {
        const buf = await part.toBuffer();
        if (buf && buf.length > 0) {
          avatarBuffer = buf;
          avatarMime = part.mimetype || '';
        }
      } else if (part.type === 'field') {
        fields[part.fieldname] = String(part.value || '');
      }
    }

    if (avatarBuffer) {
      if (!avatarMime.startsWith('image/')) {
        return res.redirect(`${basePath}?error=${encodeURIComponent('Format foto profil harus berupa gambar (JPG, PNG, WEBP).')}`, 302);
      }
      const avatarUrl = await this.uploadService.uploadBuffer(avatarBuffer, 'avatars', avatarMime);
      if (avatarUrl) {
        await this.settingsService.set(`user_avatar:${userId}`, avatarUrl);
      }
    }

    const result = await this.authService.updateProfile(userId, {
      name: fields.name || '',
      email: fields.email || '',
      phone: formatPhonePlus62(fields.phone || ''),
    });

    if ('error' in result) {
      return res.redirect(`${basePath}?error=${encodeURIComponent(result.error || 'Gagal memperbarui profil.')}`, 302);
    }

    if (result.user) {
      const token = this.authService.signToken(result.user as any);
      setAuthCookie(req, res, token);
    }

    return res.redirect(`${basePath}?saved=1`, 302);
  }

  private async handlePasswordUpdate(userId: string, req: FastifyRequest, res: FastifyReply, basePath: string) {
    const body = (req.body as Record<string, string>) || {};
    const currentPassword = body.currentPassword || '';
    const newPassword = body.newPassword || '';
    const confirmPassword = body.confirmPassword || '';

    if (!currentPassword || !newPassword) {
      return res.redirect(`${basePath}?error=${encodeURIComponent('Kata sandi saat ini dan kata sandi baru wajib diisi.')}`, 302);
    }
    if (newPassword !== confirmPassword) {
      return res.redirect(`${basePath}?error=${encodeURIComponent('Konfirmasi kata sandi baru tidak cocok.')}`, 302);
    }

    const result = await this.authService.changePassword(userId, currentPassword, newPassword);
    if ('error' in result) {
      return res.redirect(`${basePath}?error=${encodeURIComponent(result.error || 'Gagal mengganti kata sandi.')}`, 302);
    }

    return res.redirect(`${basePath}?passwordSaved=1`, 302);
  }

  /* ── Customer Profile ────────────────────────────────── */

  @Get('/dashboard/profile')
  async customerProfilePage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (!auth) return res.redirect('/auth/login', 302);
    if (auth.role === 'seller') return res.redirect('/admin/profile', 302);

    const user = await this.authService.getUserById(auth.sub);
    const userAvatar = (await this.settingsService.get(`user_avatar:${auth.sub}`)) || '';
    const { cart } = await this.sessionService.getCart(req, res, auth.sub);
    const query = (req.query as Record<string, string>) || {};

    return res.view('dashboard/profile.ejs', {
      pageTitle: 'Pengaturan Akun',
      isLoggedIn: true,
      cartCount: cart.reduce((sum, i) => sum + i.qty, 0),
      userName: user?.name || 'Customer',
      profileUser: user,
      userAvatar,
      saved: query.saved === '1',
      passwordSaved: query.passwordSaved === '1',
      error: query.error || '',
      ...i18nContext(req),
    });
  }

  @Post('/dashboard/profile')
  async customerProfileSubmit(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (!auth) return res.redirect('/auth/login', 302);
    if (auth.role === 'seller') return res.redirect('/admin/profile', 302);
    return this.handleProfileUpdate(auth.sub, req, res, '/dashboard/profile');
  }

  @Post('/dashboard/profile/password')
  async customerPasswordSubmit(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (!auth) return res.redirect('/auth/login', 302);
    if (auth.role === 'seller') return res.redirect('/admin/profile', 302);
    return this.handlePasswordUpdate(auth.sub, req, res, '/dashboard/profile');
  }

  /* ── Admin Profile ───────────────────────────────────── */

  @Get('/admin/profile')
  async adminProfilePage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = requireAdmin(req, res, this.authService);
    if (!auth) return;

    const user = await this.authService.getUserById(auth.sub);
    const userAvatar = (await this.settingsService.get(`user_avatar:${auth.sub}`)) || '';
    const query = (req.query as Record<string, string>) || {};

    return res.view('admin/profile.ejs', {
      pageTitle: 'Profil Akun — Admin',
      userName: user?.name || 'Admin',
      adminPage: 'profile',
      profileUser: user,
      userAvatar,
      saved: query.saved === '1',
      passwordSaved: query.passwordSaved === '1',
      error: query.error || '',
    });
  }

  @Post('/admin/profile')
  async adminProfileSubmit(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = requireAdmin(req, res, this.authService);
    if (!auth) return;
    return this.handleProfileUpdate(auth.sub, req, res, '/admin/profile');
  }

  @Post('/admin/profile/password')
  async adminPasswordSubmit(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = requireAdmin(req, res, this.authService);
    if (!auth) return;
    return this.handlePasswordUpdate(auth.sub, req, res, '/admin/profile');
  }
}
