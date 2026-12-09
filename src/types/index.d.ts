import 'express-serve-static-core';
import { AuthenticatedUser } from './auth.type';

declare module 'express-serve-static-core' {
  interface Request {
    requestId: string;
    user?: AuthenticatedUser;
    validated?: {
      body?: unknown;
      query?: unknown;
      params?: unknown;
    };
  }
}
