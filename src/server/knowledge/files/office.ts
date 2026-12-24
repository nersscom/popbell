import { decodeText } from './text.ts';
import { Unreadable } from './unreadable.ts';
import { at, attr, childrenOf, parseXml, textOf } from './xml.ts';
import { openZip } from './zip.ts';

/** The parts of an Office file and how they refer to each other. */
export interface Package {
  /** Path of the document itself, such as "word/document.xml". */
  main: string;
  mainXml: string;
  title: string;
  xml(path: string): string | null;
  relations(path: string): Map<string, Relation>;
}

export interface Relation {
  /** Last word of the type, such as "slide" or "hyperlink". The rest differs between editions of the standard. */
  type: string;
  /** A path in the package, or an address when it is external. */
  target: string;
  external: boolean;
}

export function openPackage(data: Uint8Array): Package {
  const zip = openZip(data);
  const xml = (path: string) => {
    const part = zip.read(path);
    return part && decodeText(part);
  };

  const relations = (path: string) => {
    const out = new Map<string, Relation>();
    const slash = path.lastIndexOf('/') + 1;
    const source = xml(`${path.slice(0, slash)}_rels/${path.slice(slash)}.rels`);
    if (!source) return out;
    for (const element of childrenOf(parseXml(source), 'Relationship')) {
      const external = attr(element, 'TargetMode') === 'External';
      const target = attr(element, 'Target') ?? '';
      out.set(attr(element, 'Id') ?? '', {
        type: (attr(element, 'Type') ?? '').split('/').at(-1)!,
        target: external ? target : resolve(path, target),
        external,
      });
    }
    return out;
  };

  const roots = [...relations('').values()];
  const main = roots.find(({ type }) => type === 'officeDocument')?.target;
  if (!main) throw new Unreadable('mismatch');
  const mainXml = xml(main);
  if (!mainXml) throw new Unreadable('damaged');
  const properties = roots.find(({ type }) => type === 'core-properties')?.target;
  const core = properties && xml(properties);
  return { main, mainXml, title: core ? textOf(at(parseXml(core), 'title')).trim() : '', xml, relations };
}

/** The first related part of a type. */
export function related(relations: Map<string, Relation>, type: string): string | undefined {
  return [...relations.values()].find((relation) => relation.type === type && !relation.external)?.target;
}

function resolve(from: string, target: string): string {
  const base = `http://package/${from}`;
  if (!URL.canParse(target, base)) return '';
  try {
    return decodeURIComponent(new URL(target, base).pathname.slice(1));
  } catch {
    return '';
  }
}
