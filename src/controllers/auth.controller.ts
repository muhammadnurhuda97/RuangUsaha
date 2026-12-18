import { Controller, Get, Optional, Post, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService } from '../services/auth.service';
import { EmailService } from '../services/email.service';
import { AddressService } from '../services/address.service';
import { setAuthCookie, clearAuthCookie, getAuthFromRequest } from '../common/auth.helper';
import { i18nContext } from '../common/view.helper';

@Controller('/auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly emailService: EmailService,
    @Optional() private readonly addressService?: AddressService,
  ) { }

  private ctx(req: FastifyRequest) {
    return { ...i18nContext(req), isLoggedIn: false, cartCount: 0 };
  }

  private sanitizeRedirect(val?: string): string {
    const clean = String(val || '').trim();
    return clean.startsWith('/') && !clean.startsWith('//') ? clean : '';
  }

  @Get('/login')
  loginPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const query = (req.query as Record<string, string>) || {};
    const safeRedirect = this.sanitizeRedirect(query.redirect);
    const auth = getAuthFromRequest(req, this.authService);
    if (auth) {
      return res.redirect(safeRedirect || (auth.role === 'seller' ? '/admin' : '/dashboard'), 302);
    }
    return res.view('auth/login.ejs', {
      pageTitle: 'Login',
      error: null,
      formData: { email: query.email || '' },
      redirect: safeRedirect,
      ...this.ctx(req),
    });
  }

  @Post('/login')
  async loginSubmit(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const { email, password, redirect } = req.body as Record<string, string>;
    const safeRedirect = this.sanitizeRedirect(redirect);
    const formData = { email: email || '' };

    if (!email || !password) {
      return res.view('auth/login.ejs', {
        pageTitle: 'Login',
        error: 'Email / No. WhatsApp dan kata sandi wajib diisi.', formData, redirect: safeRedirect, ...this.ctx(req),
      });
    }

    const result = await this.authService.login(email, password);
    if ('error' in result) {
      return res.view('auth/login.ejs', {
        pageTitle: 'Login',
        error: result.error, formData, redirect: safeRedirect, ...this.ctx(req),
      });
    }

    setAuthCookie(req, res, result.token);
    return res.redirect(safeRedirect || (result.user.role === 'seller' ? '/admin' : '/dashboard'), 302);
  }

  @Get('/register')
  registerPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const auth = getAuthFromRequest(req, this.authService);
    if (auth) {
      return res.redirect(auth.role === 'seller' ? '/admin' : '/dashboard', 302);
    }
    return res.view('auth/register.ejs', {
      pageTitle: 'Register',
      error: null, formData: {}, ...this.ctx(req),
    });
  }

  @Post('/register')
  async registerSubmit(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const { fullName, email, phone, addressLine, password, confirmPassword } = req.body as Record<string, string>;
    const formData = { fullName: fullName || '', email: email || '', phone: phone || '', addressLine: addressLine || '' };

    if (!fullName || !email || !password) {
      return res.view('auth/register.ejs', {
        pageTitle: 'Register',
        error: 'Name, email, and password are required.', formData, ...this.ctx(req),
      });
    }

    if (password.length < 8) {
      return res.view('auth/register.ejs', {
        pageTitle: 'Register',
        error: 'Password must be at least 8 characters.', formData, ...this.ctx(req),
      });
    }

    if (password !== confirmPassword) {
      return res.view('auth/register.ejs', {
        pageTitle: 'Register',
        error: 'Passwords do not match.', formData, ...this.ctx(req),
      });
    }

    const result = await this.authService.register({ email, password, name: fullName, phone });
    if ('error' in result) {
      return res.view('auth/register.ejs', {
        pageTitle: 'Register',
        error: result.error, formData, ...this.ctx(req),
      });
    }

    if ('user' in result && result.user && (addressLine || '').trim() && this.addressService && typeof this.addressService.create === 'function') {
      try {
        await this.addressService.create(result.user.id, {
          label: 'Rumah',
          recipientName: fullName.trim(),
          phone: phone || '',
          addressLine: addressLine.trim(),
          city: '',
          province: '',
          postalCode: '',
          isDefault: true,
        });
      } catch (err) {
        console.warn('[auth] Failed to save address during registration:', err);
      }
    }

    const loginResult = await this.authService.login(email, password);
    if ('token' in loginResult && loginResult.token) {
      setAuthCookie(req, res, loginResult.token);
    }

    return res.redirect('/dashboard', 302);
  }

  @Get('/forgot-password')
  forgotPasswordPage(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    return res.view('auth/forgot-password.ejs', {
      pageTitle: 'Forgot Password',
      message: null, error: null, ...this.ctx(req),
    });
  }

  @Post('/forgot-password')
  async forgotPasswordSubmit(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const { email } = req.body as Record<string, string>;
    if (email) {
      const token = await this.authService.createResetToken(email);
      if (token) {
        await this.emailService.sendPasswordReset(email, token);
      }
    }

    return res.view('auth/forgot-password.ejs', {
      pageTitle: 'Forgot Password',
      message: 'If an account with that email exists, a reset link has been sent.',
      error: null, ...this.ctx(req),
    });
  }

  @Get('/reset-password/:token')
  resetPasswordPage(@Param('token') token: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    return res.view('auth/reset-password.ejs', {
      pageTitle: 'Reset Password',
      token, error: null, ...this.ctx(req),
    });
  }

  @Post('/reset-password/:token')
  async resetPasswordSubmit(@Param('token') token: string, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const { password, confirmPassword } = req.body as Record<string, string>;

    if (!password || password.length < 8) {
      return res.view('auth/reset-password.ejs', {
        pageTitle: 'Reset Password',
        token, error: 'Password must be at least 8 characters.', ...this.ctx(req),
      });
    }

    if (password !== confirmPassword) {
      return res.view('auth/reset-password.ejs', {
        pageTitle: 'Reset Password',
        token, error: 'Passwords do not match.', ...this.ctx(req),
      });
    }

    const result = await this.authService.resetPassword(token, password);
    if ('error' in result) {
      return res.view('auth/reset-password.ejs', {
        pageTitle: 'Reset Password',
        token, error: result.error, ...this.ctx(req),
      });
    }

    return res.redirect('/auth/login', 302);
  }

  @Get('/logout')
  logout(@Res({ passthrough: true }) res: FastifyReply) {
    clearAuthCookie(res);
    return res.redirect('/', 302);
  }
}
