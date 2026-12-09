import { Router } from 'express';
import { AuthController } from '../controllers/auth.controller';
import { validateRequest } from '../middlewares/validate.middleware';
import { asyncHandler } from '../utils/async-handler';
import { loginSchema, refreshLogoutBodySchema } from '../utils/validation';

export function createAuthRouter(authController: AuthController): Router {
  const router = Router();

  router.post('/login', validateRequest({ body: loginSchema }), asyncHandler(authController.login));
  router.post(
    '/refresh',
    validateRequest({ body: refreshLogoutBodySchema }),
    asyncHandler(authController.refresh)
  );
  router.post(
    '/logout',
    validateRequest({ body: refreshLogoutBodySchema }),
    asyncHandler(authController.logout)
  );

  return router;
}
