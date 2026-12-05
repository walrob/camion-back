import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateOperatorDto } from './create-operator.dto';
import { CreateInviteDto } from 'src/invites/dto/create-invite.dto';
import { GrantAccessDto } from 'src/hr/dto/grant-access.dto';
import { LimitsService } from 'src/plans/limits.service';

/** Auditoría 0.2: desde una empresa nunca se crea ni se invita un superadmin. */
describe('rol superadmin desde una empresa', () => {
  const base = { email: 'ana@empresa.com', name: 'Ana', password: 'una-frase-larga-de-prueba' };

  it.each([
    ['CreateOperatorDto', CreateOperatorDto],
    ['CreateInviteDto', CreateInviteDto],
    ['GrantAccessDto', GrantAccessDto],
  ])('%s rechaza role=superadmin', async (_nombre, Dto) => {
    const errores = await validate(plainToInstance(Dto as never, { ...base, role: 'superadmin' }) as object);
    expect(errores.some((e) => e.property === 'role')).toBe(true);
  });

  it('CreateOperatorDto acepta un rol de empresa', async () => {
    const errores = await validate(plainToInstance(CreateOperatorDto, { ...base, role: 'admin' }));
    expect(errores.find((e) => e.property === 'role')).toBeUndefined();
  });

  it('assertRolPermitido rechaza superadmin aunque el plan no tenga lista de roles', async () => {
    const planContext = { obtener: jest.fn() };
    const limits = new LimitsService(planContext as never, {} as never, {} as never, {} as never);
    jest.spyOn(limits as never, 'limites' as never).mockResolvedValue({ roles: [] } as never);
    await expect(limits.assertRolPermitido('e1', 'superadmin')).rejects.toThrow('Rol inválido.');
    await expect(limits.assertRolPermitido('e1', 'admin')).resolves.toBeUndefined();
  });
});
