import { dummyPasswordHash, hashPassword, verifyPassword } from '../../src/auth/password';

describe('password hashing', () => {
  it('verifies the right password and rejects a wrong one', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash.startsWith('scrypt$16384$8$1$')).toBe(true);
    await expect(verifyPassword('correct horse battery', hash)).resolves.toBe(true);
    await expect(verifyPassword('correct horse batterY', hash)).resolves.toBe(false);
  });

  it('salts every hash', async () => {
    expect(await hashPassword('same')).not.toBe(await hashPassword('same'));
  });

  it('treats malformed stored values as a mismatch', async () => {
    await expect(verifyPassword('x', 'plaintext')).resolves.toBe(false);
    await expect(verifyPassword('x', 'bcrypt$a$b$c$d$e')).resolves.toBe(false);
  });

  it('normalizes unicode so the same visible password matches', async () => {
    const hash = await hashPassword('café-password');
    await expect(verifyPassword('café-password', hash)).resolves.toBe(true);
  });

  it('keeps one dummy hash for unknown emails', async () => {
    expect(await dummyPasswordHash()).toBe(await dummyPasswordHash());
  });
});
