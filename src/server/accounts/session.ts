import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Database } from '../db.js';
import { hashToken, opaqueToken } from '../auth.js';

export const sessionName = (production: boolean) =>
  production ? '__Host-jobapply' : 'jobapply';
export const sessionOptions = (production: boolean) => ({
  httpOnly: true,
  secure: production,
  sameSite: 'strict' as const,
  path: '/',
});
export async function issueSession(
  db: Database,
  req: FastifyRequest,
  reply: FastifyReply,
  owner: string,
  production: boolean,
) {
  const token = opaqueToken(),
    name = sessionName(production);
  await db.transaction(async (sql) => {
    await sql.query('DELETE FROM sessions WHERE expires_at<=now()');
    if (req.cookies[name])
      await sql.query('DELETE FROM sessions WHERE token_hash=$1', [
        hashToken(req.cookies[name]!),
      ]);
    await sql.query(
      "INSERT INTO sessions(token_hash,applicant_id,expires_at) VALUES($1,$2,now()+interval '7 days')",
      [hashToken(token), owner],
    );
  });
  reply.setCookie(name, token, {
    ...sessionOptions(production),
    maxAge: 7 * 86400,
  });
}
