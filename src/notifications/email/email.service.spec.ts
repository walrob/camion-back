import { EmailService, htmlATexto } from './email.service';

describe('EmailService', () => {
  const enviados: any[] = [];
  const svc = new EmailService({
    sendMail: async (o: any) => {
      enviados.push(o);
    },
  } as any);

  beforeEach(() => {
    enviados.length = 0;
    process.env.FRONT_URL = 'https://app.test';
    delete process.env.EMAIL_ENABLED;
    delete process.env.EMAIL_ASSETS_URL;
  });

  it('agrega la versión en texto plano, sin el preheader y con los enlaces legibles', async () => {
    await svc.sendEmailResetPassword('a@b.c', 'tok');
    const [mail] = enviados;

    expect(mail.text).toContain('Restablecé tu contraseña');
    expect(mail.text).toContain('https://app.test/auth/reset-password?token=tok');
    expect(mail.text).not.toContain('Pediste cambiar la contraseña');
    expect(mail.text).not.toMatch(/<[a-z]/i);
  });

  it('escapa los nombres que cargan los usuarios', async () => {
    await svc.sendInvitacion('a@b.c', {
      token: 't',
      empresa: '<script>x</script>',
      rol: 'Chofer',
      invitadoPor: '<img src=x>',
      expiresAt: new Date(),
    });
    const { html } = enviados[0];

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('toma el logo de EMAIL_ASSETS_URL cuando está definido', async () => {
    process.env.EMAIL_ASSETS_URL = 'https://cdn.test';
    await svc.sendPasswordChanged('a@b.c');

    expect(enviados[0].html).toContain('https://cdn.test/images/email/logo-camionex.png');
  });

  it('no manda nada con EMAIL_ENABLED=false', async () => {
    process.env.EMAIL_ENABLED = 'false';
    await svc.sendPasswordChanged('a@b.c');

    expect(enviados).toHaveLength(0);
  });

  it('htmlATexto usa el texto alternativo de las imágenes', () => {
    expect(htmlATexto('<a href="https://x.test"><img alt="CamioNex" src="l.png"></a>')).toBe(
      'CamioNex (https://x.test)',
    );
  });
});
