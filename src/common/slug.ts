import { randomBytes } from 'node:crypto';

/** "Acme Inc." -> "acme-inc-3f9a1c". The suffix keeps slugs unique without a lookup. */
export function slugify(name: string): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/g, '') || 'workspace';
  return `${base}-${randomBytes(3).toString('hex')}`;
}
