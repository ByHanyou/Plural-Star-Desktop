import '../network/secureRandom';
import nacl from 'tweetnacl';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { parseSecretHash } from './locks';

export const SECRET_KDF = { m: 19456, t: 2, p: 1 } as const;
const SALT_BYTES = 16;
const HASH_BYTES = 32;
const MAXMEM = 2 ** 27;

type KdfParams = { m: number; t: number; p: number };

const derive = (secret: string, salt: Uint8Array, params: KdfParams): Promise<Uint8Array> =>
  argon2idAsync(utf8ToBytes(secret), salt, { m: params.m, t: params.t, p: params.p, dkLen: HASH_BYTES, maxmem: MAXMEM, asyncTick: 20 });

export const hashSecret = async (secret: string): Promise<string> => {
  const salt = nacl.randomBytes(SALT_BYTES);
  const hash = await derive(secret, salt, SECRET_KDF);
  return ['argon2id', SECRET_KDF.m, SECRET_KDF.t, SECRET_KDF.p, bytesToHex(salt), bytesToHex(hash)].join(':');
};

export const verifySecret = async (secret: string, stored: string): Promise<boolean> => {
  const parts = parseSecretHash(stored);
  if (!parts) return false;
  const got = await derive(secret, hexToBytes(parts.salt), parts);
  return nacl.verify(got, hexToBytes(parts.hash));
};

export const checkSecret = async (input: string, hash?: string, legacy?: string): Promise<boolean> => {
  try {
    if (hash && parseSecretHash(hash)) return await verifySecret(input, hash);
    return !!legacy && input === legacy;
  } catch {
    return false;
  }
};

export const migrateSecret = async (hash?: string, legacy?: string): Promise<string | undefined> =>
  hash && parseSecretHash(hash) ? hash : legacy ? hashSecret(legacy) : undefined;

export const nextSecretHash = async (on: boolean, typed: string, hash?: string, legacy?: string): Promise<string | undefined> =>
  !on ? undefined : typed ? hashSecret(typed) : migrateSecret(hash, legacy);
