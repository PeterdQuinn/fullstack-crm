import 'server-only';
import { cookies, headers } from 'next/headers';
import { basicCredentials, matchesSeedBasic, readSession, SESSION_COOKIE } from '@/lib/session';

// Any signed-in CRM account can use HQ. The username on a new record is the
// account that created it. Gateway Basic auth still resolves to the env seed.
export async function hqOwner() {
  const session = await readSession((await cookies()).get(SESSION_COOKIE)?.value);
  if (session) return { username: session.username, role: 'owner' as const };
  const presented = basicCredentials((await headers()).get('authorization'));
  if (!presented || !matchesSeedBasic(presented.username, presented.password)) return null;
  return { username: presented.username, role: 'owner' as const };
}
