import { cellValue, csvCell, safeName, SENSITIVE_COLUMN } from './data-export.specs';
import { extensionOf } from './data-export.service';

describe('csvCell', () => {
  it('neutraliza lo que Excel tomaría como fórmula', () => {
    expect(csvCell('=SUMA(A1)')).toBe("'=SUMA(A1)");
    expect(csvCell('+54 9 11')).toBe("'+54 9 11");
    expect(csvCell('@usuario')).toBe("'@usuario");
    expect(csvCell('-texto')).toBe("'-texto");
  });

  it('los números negativos siguen siendo números', () => {
    expect(csvCell('-150.00')).toBe('-150.00');
    expect(csvCell(-3)).toBe('-3');
  });

  it('entrecomilla comas, comillas y saltos de línea', () => {
    expect(csvCell('Pérez, Juan')).toBe('"Pérez, Juan"');
    expect(csvCell('dice "hola"')).toBe('"dice ""hola"""');
    expect(csvCell('a\nb')).toBe('"a\nb"');
  });

  it('fechas en ISO, JSON como texto y vacíos', () => {
    expect(csvCell(new Date('2026-12-04T10:00:00Z'))).toBe('2026-12-04T10:00:00.000Z');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
    expect(csvCell(null)).toBe('');
  });
});

describe('cellValue', () => {
  it('los booleanos de MySQL (0/1) salen como verdadero/falso', () => {
    expect(cellValue(1, true)).toBe(true);
    expect(cellValue(0, true)).toBe(false);
    expect(cellValue(['S', 'M'])).toBe('["S","M"]');
  });
});

describe('safeName', () => {
  it('no deja salir de la carpeta ni usar caracteres inválidos', () => {
    expect(safeName('../../etc/passwd')).toBe('-..-etc-passwd');
    expect(safeName('a:b*c?.png')).toBe('a-b-c-.png');
    expect(safeName('   ')).toBe('archivo');
  });
});

describe('SENSITIVE_COLUMN', () => {
  it('descarta credenciales y claves internas de archivos', () => {
    for (const c of ['token', 'tokenHash', 'contentHash', 'password', 'totpSecret', 's3Key', 'fileKey', 'photoKey', 'signatureKey', 'pdfKey', 'invoiceKey']) {
      expect(SENSITIVE_COLUMN.test(c)).toBe(true);
    }
  });

  it('la clave de un ítem de checklist o de catálogo es dato y sale', () => {
    for (const c of ['key', 'name', 'logoUrl', 'code', 'cuit']) {
      expect(SENSITIVE_COLUMN.test(c)).toBe(false);
    }
  });
});

describe('extensionOf', () => {
  it('toma la extensión de la clave de S3', () => {
    expect(extensionOf('empresas/e1/documentos/abc.PDF')).toBe('.pdf');
    expect(extensionOf('firmas/sin-extension')).toBe('');
    expect(extensionOf('a.b/c')).toBe('');
  });
});
