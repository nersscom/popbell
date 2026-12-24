import { deflateSync } from 'node:zlib';

/** The smallest valid PDF with one line of text. */
export function pdf(text: string): Uint8Array {
  return build(Buffer.from(`BT /F1 12 Tf 72 720 Td (${text}) Tj ET`));
}

/** A small file whose page unpacks to this many megabytes. */
export function packedPdf(megabytes: number): Uint8Array {
  const line = '(hello) Tj ';
  const text = line.repeat(Math.ceil((megabytes * 1_000_000) / line.length));
  return build(deflateSync(`BT /F1 12 Tf ${text} ET`), '/Filter /FlateDecode ');
}

/** A page that says "A" to a viewer, and `sign` to whoever copies its text. */
export function pdfWithSign(sign: string): Uint8Array {
  const code = sign.codePointAt(0)!.toString(16).padStart(4, '0');
  const map = `/CIDInit /ProcSet findresource begin begincmap 1 begincodespacerange <00> <ff> endcodespacerange 1 beginbfchar <41> <${code}> endbfchar endcmap end`;
  const page = 'BT /F1 12 Tf 72 720 Td (A) Tj ET';
  return write([
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    ],
    [`<< /Length ${page.length} >>\nstream\n${page}\nendstream`],
    ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>'],
    [`<< /Length ${map.length} >>\nstream\n${map}\nendstream`],
  ]);
}

/** A grey picture that fills this part of a page: left, bottom, width and height from 0 to 1. */
export interface Scan {
  shade: number;
  box?: [left: number, bottom: number, width: number, height: number];
}

/** One page for each entry: a line of text, or the pictures that a scanner made of it. */
export function pagesPdf(pages: (string | Scan[])[], { rotate = 0 } = {}): Uint8Array {
  const objects: (string | Buffer)[][] = [
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    [],
    ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
  ];
  const add = (...object: (string | Buffer)[]) => objects.push(object);
  const stream = (dict: string, data: Buffer) =>
    add(`<< ${dict} /Length ${data.length} >>\nstream\n`, data, '\nendstream');
  const kids = pages.map((page) => {
    if (typeof page === 'string') {
      const content = stream('', Buffer.from(`BT /F1 12 Tf 72 720 Td (${page}) Tj ET`));
      return add(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents ${content} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      );
    }
    const images = page.map(({ shade }) =>
      stream(
        '/Type /XObject /Subtype /Image /Width 60 /Height 80 /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /FlateDecode',
        deflateSync(Buffer.alloc(60 * 80, shade)),
      ),
    );
    const paint = page.map(
      ({ box: [x, y, width, height] = [0, 0, 1, 1] }, i) =>
        `q ${width * 600} 0 0 ${height * 800} ${x * 600} ${y * 800} cm /I${i} Do Q`,
    );
    const content = stream('', Buffer.from(paint.join('\n')));
    const names = images.map((image, i) => `/I${i} ${image} 0 R`).join(' ');
    return add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Rotate ${rotate} /Contents ${content} 0 R /Resources << /XObject << ${names} >> >> >>`,
    );
  });
  objects[1] = [`<< /Type /Pages /Kids [${kids.map((n) => `${n} 0 R`).join(' ')}] /Count ${kids.length} >>`];
  return write(objects);
}

function build(stream: Buffer, filter = ''): Uint8Array {
  return write([
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    ],
    [`<< ${filter}/Length ${stream.length} >>\nstream\n`, stream, '\nendstream'],
    ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],
  ]);
}

function write(objects: (string | Buffer)[][]): Uint8Array {
  const parts: Buffer[] = [];
  let length = 0;
  const add = (part: string | Buffer) => {
    parts.push(Buffer.from(part));
    length += part.length;
  };
  add('%PDF-1.4\n');
  const offsets = objects.map((object, i) => {
    const at = length;
    add(`${i + 1} 0 obj\n`);
    object.forEach(add);
    add('\nendobj\n');
    return at;
  });
  const start = length;
  add(
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`,
  );
  add(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`);
  return Buffer.concat(parts);
}
