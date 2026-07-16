import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { Transporter } from 'nodemailer';

type MailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
};

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly enabled: boolean;
  private readonly failHard: boolean;
  private readonly from: string | null;
  private readonly replyTo?: string;
  private transporter?: Transporter;

  constructor(private readonly config: ConfigService) {
    this.enabled = Boolean(this.config.get<boolean>('MAIL_ENABLED'));
    this.failHard = Boolean(this.config.get<boolean>('MAIL_FAIL_HARD'));
    this.replyTo = this.config.get<string>('MAIL_REPLY_TO') ?? undefined;

    if (!this.enabled) {
      this.from = null;
      this.logger.warn('MailService disabled (MAIL_ENABLED=false)');
      return;
    }

    const host = this.getRequired('MAIL_HOST');
    const port = Number(this.getRequired('MAIL_PORT'));
    const user = this.getRequired('MAIL_USER');
    const pass = this.getRequired('MAIL_PASS');
    const fromEmail = this.getRequired('MAIL_FROM');
    const fromName = this.config.get<string>('MAIL_FROM_NAME');

    const secure =
      typeof this.config.get<boolean>('MAIL_SECURE') === 'boolean'
        ? Boolean(this.config.get<boolean>('MAIL_SECURE'))
        : port === 465;

    this.from = fromName ? `${fromName} <${fromEmail}>` : fromEmail;

    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
    });
  }

  async sendPasswordReset(email: string, link: string): Promise<void> {
    const subject = 'Restablecer contraseña';
    const text = `Solicitaste restablecer tu contraseña. Usa este enlace: ${link}`;
    const html = `
      <p>Solicitaste restablecer tu contraseña.</p>
      <p><a href="${link}">Haz clic aquí para restablecerla</a></p>
      <p>Si no solicitaste este cambio, ignora este mensaje.</p>
    `;

    await this.send({ to: email, subject, text, html });
  }

  private async send(message: MailMessage): Promise<void> {
    if (!this.enabled) {
      this.logger.log(`Mail disabled → ${message.subject} to ${message.to}`);
      return;
    }

    if (!this.transporter || !this.from) {
      const error = new Error('Mail transporter not initialized');
      this.handleError(error, message);
      return;
    }

    try {
      await this.transporter.sendMail({
        from: this.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        replyTo: this.replyTo,
      });
    } catch (err) {
      const error = err instanceof Error ? err : new Error('Mail send failed');
      this.handleError(error, message);
    }
  }

  private handleError(error: Error, message: MailMessage): void {
    this.logger.error(`Failed to send email to ${message.to}: ${error.message}`);
    if (this.failHard) {
      throw error;
    }
  }

  private getRequired(key: string): string {
    const value = this.config.get<string>(key);
    if (!value) {
      throw new Error(`Mail config missing: ${key}`);
    }
    return value;
  }
}
