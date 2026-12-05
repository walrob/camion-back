import { acceptedFileKind, detectFileKind } from './file-signature.util';

const bytes = (...b: number[]) => Buffer.from(b);
const text = (s: string) => Buffer.from(s, 'latin1');

describe('detectFileKind', () => {
  it('reconoce imágenes y PDF por contenido', () => {
    expect(detectFileKind(bytes(0xff, 0xd8, 0xff, 0xe0))).toEqual({ mime: 'image/jpeg', ext: 'jpg' });
    expect(detectFileKind(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))?.mime).toBe(
      'image/png',
    );
    expect(detectFileKind(text('RIFF\0\0\0\0WEBPVP8 '))?.mime).toBe('image/webp');
    expect(detectFileKind(text('%PDF-1.7\n'))?.ext).toBe('pdf');
  });

  it('reconoce audio y video, y desempata el contenedor con el tipo declarado', () => {
    expect(detectFileKind(text('ID3\x04'))?.mime).toBe('audio/mpeg');
    expect(detectFileKind(text('OggS\0'))?.mime).toBe('audio/ogg');
    expect(detectFileKind(text('RIFF\0\0\0\0WAVEfmt '))?.mime).toBe('audio/wav');
    expect(detectFileKind(text('\0\0\0\x18ftypisom'))?.mime).toBe('video/mp4');
    expect(detectFileKind(text('\0\0\0\x18ftypqt  '))?.mime).toBe('video/quicktime');
    expect(detectFileKind(text('\0\0\0\x18ftypM4A '))?.mime).toBe('audio/mp4');
    const webm = bytes(0x1a, 0x45, 0xdf, 0xa3, 0);
    expect(detectFileKind(webm)?.mime).toBe('video/webm');
    expect(detectFileKind(webm, 'audio/webm;codecs=opus')?.mime).toBe('audio/webm');
  });

  it('no reconoce SVG, HTML ni ejecutables', () => {
    expect(detectFileKind(text('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(detectFileKind(text('<!doctype html><script>alert(1)</script>'))).toBeNull();
    expect(detectFileKind(bytes(0x4d, 0x5a, 0x90, 0))).toBeNull();
  });
});

describe('acceptedFileKind', () => {
  const jpg = bytes(0xff, 0xd8, 0xff, 0xe0);
  const pdf = text('%PDF-1.4');
  const mp3 = text('ID3\x04');

  it('el logo y el avatar sólo aceptan imágenes', () => {
    expect(acceptedFileKind(jpg, 'imagen')?.mime).toBe('image/jpeg');
    expect(acceptedFileKind(pdf, 'imagen')).toBeNull();
  });

  it('los documentos aceptan imágenes y PDF, no audio', () => {
    expect(acceptedFileKind(pdf, 'documento')?.mime).toBe('application/pdf');
    expect(acceptedFileKind(mp3, 'documento')).toBeNull();
  });

  it('la evidencia de incidentes acepta audio', () => {
    expect(acceptedFileKind(mp3, 'evidencia')?.mime).toBe('audio/mpeg');
  });

  it('un HTML con extensión de imagen se rechaza: manda el contenido', () => {
    expect(acceptedFileKind(text('<html><body>hola</body></html>'), 'imagen', 'image/png')).toBeNull();
  });
});
