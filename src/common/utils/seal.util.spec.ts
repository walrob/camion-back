import { checklistSeal, oeaSeal, sealStatus } from './seal.util';

const base = {
  id: 'c1',
  companyId: 'e1',
  tripId: 't1',
  truckId: 'k1',
  driverId: 'd1',
  lat: -34.6037,
  lng: '-58.381600',
  signatureKey: 'attachments/firma.png',
  signedAt: new Date('2026-12-01T10:00:00.789Z'),
  items: [
    { key: 'b', label: 'Luces', answer: 'yes', status: 'ok', notes: null },
    { key: 'a', label: 'Frenos', answer: 'yes', status: 'ok', notes: '' },
  ],
};

describe('sello de integridad (auditoría 3.3)', () => {
  it('el mismo contenido da el mismo sello, aunque cambien el orden y el formato de la base', () => {
    const leidoDeLaBase = {
      ...base,
      lat: '-34.603700',
      lng: -58.3816,
      // MySQL guarda sin milisegundos.
      signedAt: '2026-12-01T10:00:00.000Z',
      items: [...base.items].reverse(),
    };
    expect(checklistSeal(leidoDeLaBase)).toBe(checklistSeal(base));
  });

  it('cambiar una respuesta, la firma o la fecha cambia el sello', () => {
    const sello = checklistSeal(base);
    expect(
      checklistSeal({ ...base, items: [{ ...base.items[0], answer: 'no' }, base.items[1]] }),
    ).not.toBe(sello);
    expect(checklistSeal({ ...base, signatureKey: 'otra.png' })).not.toBe(sello);
    expect(checklistSeal({ ...base, signedAt: new Date('2026-12-02T10:00:00Z') })).not.toBe(sello);
  });

  it('OEA: cambiar un precinto cambia el sello', () => {
    const oea = { id: 'o1', companyId: 'e1', customsSealNumber: 'A1', items: [] };
    expect(oeaSeal({ ...oea, customsSealNumber: 'A2' })).not.toBe(oeaSeal(oea));
  });

  it('sealStatus distingue sin sellar, válido y alterado', () => {
    expect(sealStatus(null, null, 'x').sellado).toBe(false);
    expect(sealStatus('x', 1, 'x').valido).toBe(true);
    expect(sealStatus('x', 1, 'y').valido).toBe(false);
  });
});
