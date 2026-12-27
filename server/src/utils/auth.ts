import { bearerAuth } from 'hono/bearer-auth';

export const secretAuth = bearerAuth<{ Bindings: Env }>({
    verifyToken: (token, c) => {
        return token === c.env.ADMIN_KEY;
    },
});