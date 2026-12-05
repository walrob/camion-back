import * as XLSX from 'xlsx';
import { buildXlsx, neutralizeFormula } from './excel.util';

describe('neutralizeFormula (auditoría 2.7)', () => {
  it('antepone un apóstrofo a lo que empieza como fórmula', () => {
    expect(neutralizeFormula('=HYPERLINK("http://x","clic")')).toBe('\'=HYPERLINK("http://x","clic")');
    expect(neutralizeFormula('+54 cmd')).toBe("'+54 cmd");
    expect(neutralizeFormula('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(neutralizeFormula('-1+2')).toBe("'-1+2");
    expect(neutralizeFormula('\t=1')).toBe("'\t=1");
  });

  it('deja como están los números, los números con signo y el guion solo', () => {
    expect(neutralizeFormula(42)).toBe(42);
    expect(neutralizeFormula('-12,5')).toBe('-12,5');
    expect(neutralizeFormula('+15')).toBe('+15');
    expect(neutralizeFormula('-')).toBe('-');
    expect(neutralizeFormula('Juan Pérez')).toBe('Juan Pérez');
  });

  it('el Excel exportado no lleva fórmulas', () => {
    const buf = buildXlsx('Hoja', ['Nombre'], [{ Nombre: '=1+1' }]);
    const ws = XLSX.read(buf).Sheets.Hoja;
    expect(ws.A2.f).toBeUndefined();
    expect(ws.A2.v).toBe("'=1+1");
  });
});
