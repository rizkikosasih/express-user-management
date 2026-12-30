import { PrismaClient } from './generated/prisma/client';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { Express, NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import { EnvConfig, getEnv } from './config/env';
import { openApiSpec } from './config/swagger';
import { AuthController } from './controllers/auth.controller';
import { UserController } from './controllers/user.controller';
import { createAuthMiddleware } from './middlewares/auth.middleware';
import { errorMiddleware } from './middlewares/error.middleware';
import { createRateLimiter } from './middlewares/rate-limit.middleware';
import { requestIdMiddleware } from './middlewares/request-id.middleware';
import { Database, getDatabase, pingPrisma } from './prisma/client';
import { AuditRepository } from './repositories/audit.repository';
import { AuthRepository } from './repositories/auth.repository';
import { UserRepository } from './repositories/user.repository';
import { createAuthRouter } from './routes/auth.route';
import { createUserRouter } from './routes/user.route';
import { AuditService } from './services/audit.service';
import { AuthService } from './services/auth.service';
import { UserService } from './services/user.service';
import { asyncHandler } from './utils/async-handler';
import { AppRedisClient, getRedisClient, pingRedis } from './utils/redis';

export interface AppDependencies {
  database?: Database;
  redis?: AppRedisClient;
  env?: EnvConfig;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
}

function createHelmetMiddleware(): (req: Request, res: Response, next: NextFunction) => void {
  const apiHelmet = helmet();
  const docsHelmet = helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:']
      }
    }
  });

  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.path.startsWith('/api/docs')) {
      docsHelmet(req, res, next);
      return;
    }
    apiHelmet(req, res, next);
  };
}

function registerHealthAndDocs(app: Express, prisma: PrismaClient, redis: AppRedisClient): void {
  app.get(
    '/api/v1/health',
    asyncHandler(async (_req: Request, res: Response): Promise<void> => {
      const [dbOk, redisOk] = await Promise.all([pingPrisma(prisma), pingRedis(redis)]);
      const healthy = dbOk && redisOk;
      res.status(healthy ? 200 : 503).json({
        status: healthy ? 'ok' : 'degraded',
        services: {
          database: dbOk ? 'up' : 'down',
          redis: redisOk ? 'up' : 'down'
        },
        timestamp: new Date().toISOString()
      });
    })
  );

  app.get('/api/docs.json', (_req: Request, res: Response): void => {
    res.status(200).json(openApiSpec);
  });
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));
}

function registerApiRoutes(
  app: Express,
  { prisma, callProcedure }: Database,
  redis: AppRedisClient,
  env: EnvConfig
): void {
  const userRepository = new UserRepository(prisma, callProcedure);
  const authRepository = new AuthRepository(redis);
  const auditRepository = new AuditRepository(prisma);

  const auditService = new AuditService(auditRepository);
  const authService = new AuthService(userRepository, authRepository, env);
  const userService = new UserService(
    prisma,
    userRepository,
    auditService,
    redis,
    authRepository,
    env.BCRYPT_ROUNDS
  );

  const authController = new AuthController(authService, env);
  const userController = new UserController(userService);
  const authHandler = createAuthMiddleware(
    (familyId) => authRepository.isFamilyActive(familyId),
    env.JWT_SECRET
  );

  app.use('/api/v1/auth', createAuthRouter(authController));
  app.use('/api/v1/users', createUserRouter(userController, authHandler));
}

export function createApp(deps?: AppDependencies): Express {
  const env = deps?.env ?? getEnv();
  const database = deps?.database ?? getDatabase();
  const redis = deps?.redis ?? getRedisClient();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY_HOPS);
  app.use(requestIdMiddleware);
  app.use(createHelmetMiddleware());
  app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));
  app.use(cookieParser());
  app.use(express.json({ limit: '100kb' }));
  app.use(
    createRateLimiter({
      windowMs: deps?.rateLimitWindowMs ?? env.RATE_LIMIT_WINDOW_MS,
      max: deps?.rateLimitMax ?? env.RATE_LIMIT_MAX
    })
  );

  registerHealthAndDocs(app, database.prisma, redis);
  registerApiRoutes(app, database, redis, env);

  app.use((_req: Request, res: Response): void => {
    res.status(404).json({ message: 'Resource tidak ditemukan' });
  });
  app.use(errorMiddleware);

  return app;
}
