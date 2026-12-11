import { createHash, randomBytes } from 'node:crypto';

/** 256-bit random token. Only its SHA-256 is stored, so a database leak exposes no usable invites. */
export function newInvitationToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashInvitationToken(token) };
}

export function hashInvitationToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
