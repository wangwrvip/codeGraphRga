import type { SessionData } from 'express-session';

declare module 'express-session' {
  interface SessionData {
    userId?: number;
  }
}

declare module 'express' {
  interface Request {
    user?: { id: number; username: string; role: 'admin' | 'user' };
  }
}
