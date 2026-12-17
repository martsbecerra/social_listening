// ==========================================================================
// mailer.js
// --------------------------------------------------------------------------
// Envío de mails con Nodemailer y SMTP (por defecto, Gmail): el magic link
// de login y, desde diciembre 2026, la alerta a los operadores cuando la
// cuenta del modelo no responde (src/alertaModelo.js, uno por incidente).
//
// Con Gmail hace falta una "contraseña de aplicación" (no la contraseña
// normal): https://myaccount.google.com/apppasswords
// ==========================================================================

const nodemailer = require('nodemailer');

let transporter = null;

function smtpConfigError() {
  const missing = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'].filter((key) => !process.env[key]);
  if (missing.length === 0) return null;
  return new Error(
    `Faltan ${missing.join(', ')} en el .env. Sin SMTP_HOST, Nodemailer intenta 127.0.0.1 y el magic link no sale.`
  );
}

function getTransporter() {
  const configError = smtpConfigError();
  if (configError) throw configError;

  if (transporter) return transporter;

  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 465),
    secure: Number(process.env.SMTP_PORT || 465) === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  return transporter;
}

/**
 * Mail del magic link de login. El URL se arma con APP_BASE_URL, nunca
 * con el header Host.
 */
async function sendMagicLinkEmail({ email, rawToken }) {
  const base = (process.env.APP_BASE_URL || '').replace(/\/$/, '');
  if (!base) {
    throw new Error('APP_BASE_URL no está configurado en el .env');
  }

  const verifyUrl = `${base}/login-verify.html?token=${encodeURIComponent(rawToken)}`;

  await getTransporter().sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: email,
    subject: 'Tu link para entrar — Social Listening',
    text: [
      'Hacé clic en este link para entrar. Vence en 15 minutos y se usa una sola vez.',
      '',
      verifyUrl,
      '',
      'Si no pediste entrar, ignorá este mail.',
    ].join('\n'),
  });
}

/**
 * Un aviso de la app a una lista de correos (src/alertaModelo.js). Texto
 * plano, sin links con secretos. Tira si no hay SMTP o falla el envío: quien
 * llama lo atrapa.
 * @param {{ to: string[], subject: string, text: string }} mail
 */
async function sendAlerta({ to, subject, text }) {
  const para = (Array.isArray(to) ? to : [to]).filter(Boolean);
  if (para.length === 0) throw new Error('sendAlerta: sin destinatarios');
  await getTransporter().sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: para.join(', '),
    subject,
    text,
  });
}

module.exports = { sendMagicLinkEmail, sendAlerta };
