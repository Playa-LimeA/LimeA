import { DurableObject } from 'cloudflare:workers';
import { ApiError } from './http.ts';
import { hashPassword, verifyPassword } from './password.ts';

// Internal RPC only. D1 owns the password records. Never persist or log credentials here.
export class PasswordObject extends DurableObject {
  hash(password: string) {
    return hashPassword(password);
  }

  verify(password: string, record: string | null) {
    return verifyPassword(password, record);
  }
}

export async function withPasswordObject<T>(
  env: Env,
  key: string,
  run: (object: DurableObjectStub<PasswordObject>) => Promise<T>,
): Promise<T> {
  try {
    // cf infers an untyped namespace for a binding that references its worker by name.
    const objects = env.PASSWORDS as DurableObjectNamespace<PasswordObject>;
    return await run(objects.getByName(key));
  } catch {
    // Keep failures out of the credential-error path. Never retry scrypt on the HTTP worker.
    throw new ApiError('unavailable', 503);
  }
}
