import { RequestHandler, Router } from 'express';
import { UserController } from '../controllers/user.controller';
import { authMiddleware } from '../middlewares/auth.middleware';
import { authorize } from '../middlewares/rbac.middleware';
import { validateRequest } from '../middlewares/validate.middleware';
import { asyncHandler } from '../utils/async-handler';
import {
  changePasswordSchema,
  createUserSchema,
  deleteUserSchema,
  exportUsersQuerySchema,
  listUsersQuerySchema,
  patchUserSchema,
  replaceUserSchema,
  userIdParamSchema
} from '../utils/validation';

export function createUserRouter(
  userController: UserController,
  authHandler: RequestHandler = authMiddleware
): Router {
  const router = Router();

  router.get(
    '/',
    authHandler,
    authorize({ anyPermission: 'users:list' }),
    validateRequest({ query: listUsersQuerySchema }),
    asyncHandler(userController.listUsers)
  );

  router.get(
    '/summary',
    authHandler,
    authorize({ anyPermission: 'users:summary' }),
    asyncHandler(userController.getSummary)
  );

  router.get(
    '/export',
    authHandler,
    authorize({ anyPermission: 'users:export' }),
    validateRequest({ query: exportUsersQuerySchema }),
    asyncHandler(userController.exportUsers)
  );

  router.post(
    '/',
    authHandler,
    authorize({ anyPermission: 'users:create' }),
    validateRequest({ body: createUserSchema }),
    asyncHandler(userController.createUser)
  );

  router.get(
    '/:id',
    authHandler,
    validateRequest({ params: userIdParamSchema }),
    authorize({ anyPermission: 'users:read:any', ownPermission: 'users:read:own' }),
    asyncHandler(userController.getUserById)
  );

  router.put(
    '/:id',
    authHandler,
    validateRequest({ params: userIdParamSchema }),
    authorize({ anyPermission: 'users:edit:any', ownPermission: 'users:edit:own' }),
    validateRequest({ body: replaceUserSchema }),
    asyncHandler(userController.replaceUser)
  );

  router.patch(
    '/:id',
    authHandler,
    validateRequest({ params: userIdParamSchema }),
    authorize({ anyPermission: 'users:edit:any', ownPermission: 'users:edit:own' }),
    validateRequest({ body: patchUserSchema }),
    asyncHandler(userController.patchUser)
  );

  router.put(
    '/:id/password',
    authHandler,
    validateRequest({ params: userIdParamSchema }),
    authorize({ anyPermission: 'users:password:any', ownPermission: 'users:password:own' }),
    validateRequest({ body: changePasswordSchema }),
    asyncHandler(userController.changePassword)
  );

  router.delete(
    '/:id',
    authHandler,
    validateRequest({ params: userIdParamSchema }),
    authorize({ anyPermission: 'users:delete:any' }),
    validateRequest({ body: deleteUserSchema }),
    asyncHandler(userController.deleteUser)
  );

  router.post(
    '/:id/restore',
    authHandler,
    validateRequest({ params: userIdParamSchema }),
    authorize({ anyPermission: 'users:restore:any' }),
    asyncHandler(userController.restoreUser)
  );

  return router;
}
