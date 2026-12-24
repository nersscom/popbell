import { expect, it } from 'vitest';
import { csvText } from '../../../src/admin/lib/csv.ts';

it('reads a CSV file in the encoding of the system that Excel ran on', () => {
  const german = 'Wie lange dauert die Lieferung nach Österreich?;Für Größe M zwei Tage;';
  const french = 'Combien de temps\u00a0?;Livré à «\u00a0Orléans\u00a0» en deux journées;';
  for (const text of [german, french]) expect(csvText(Buffer.from(text, 'latin1'))).toBe(text);
  // "价格?,20元" in GBK.
  const chinese = [0xbc, 0xdb, 0xb8, 0xf1, 0x3f, 0x2c, 0x32, 0x30, 0xd4, 0xaa];
  expect(csvText(Uint8Array.from(chinese))).toBe('价格?,20元');
  expect(csvText(Buffer.from('\ufeffGröße?,价格'))).toBe('Größe?,价格');
});
