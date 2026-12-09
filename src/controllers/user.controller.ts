import { Request, Response } from 'express';
import { pipeline } from 'stream/promises';
import { UserService } from '../services/user.service';
import { AuthenticatedUser } from '../types/auth.type';
import {
  CreateUserInput,
  PatchUserInput,
  ReplaceUserInput,
  UserExportQuery,
  UserListQuery
} from '../types/user.type';
import { UnauthorizedError } from '../utils/errors';

interface IdParam {
  id: number;
}

interface ChangePasswordBody {
  password: string;
}

interface DeleteUserBody {
  confirm_password: string;
}

export class UserController {
  constructor(private readonly userService: UserService) {}

  private requireActor(req: Request): AuthenticatedUser {
    if (!req.user) {
      throw new UnauthorizedError();
    }
    return req.user;
  }

  private getTargetId(req: Request): number {
    const params = req.validated?.params as IdParam | undefined;
    if (params && Number.isInteger(params.id)) {
      return params.id;
    }
    return Number(req.params.id);
  }

  listUsers = async (req: Request, res: Response): Promise<void> => {
    const query = req.validated?.query as UserListQuery;
    const result = await this.userService.listUsers(query);
    res.status(200).json(result);
  };

  getSummary = async (_req: Request, res: Response): Promise<void> => {
    const summary = await this.userService.getActiveUsersSummary();
    res.status(200).json({ data: summary });
  };

  exportUsers = async (req: Request, res: Response): Promise<void> => {
    const query = req.validated?.query as UserExportQuery;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="users-export.csv"');

    const csvStream = this.userService.exportUsersCsv(query);
    await pipeline(csvStream, res);
  };

  getUserById = async (req: Request, res: Response): Promise<void> => {
    const id = this.getTargetId(req);
    const user = await this.userService.getUserById(id);
    res.status(200).json({ data: user });
  };

  createUser = async (req: Request, res: Response): Promise<void> => {
    const actor = this.requireActor(req);
    const body = (req.validated?.body ?? req.body) as CreateUserInput;
    const created = await this.userService.createUser(actor, body);

    res.status(201).location(`/api/v1/users/${created.id}`).json({ data: created });
  };

  replaceUser = async (req: Request, res: Response): Promise<void> => {
    const actor = this.requireActor(req);
    const id = this.getTargetId(req);
    const body = (req.validated?.body ?? req.body) as ReplaceUserInput;
    const modified = await this.userService.replaceUser(actor, id, body);

    res.status(200).json({ data: modified });
  };

  patchUser = async (req: Request, res: Response): Promise<void> => {
    const actor = this.requireActor(req);
    const id = this.getTargetId(req);
    const body = (req.validated?.body ?? req.body) as PatchUserInput;
    const modified = await this.userService.patchUser(actor, id, body);

    res.status(200).json({ data: modified });
  };

  changePassword = async (req: Request, res: Response): Promise<void> => {
    const actor = this.requireActor(req);
    const id = this.getTargetId(req);
    const body = (req.validated?.body ?? req.body) as ChangePasswordBody;
    await this.userService.changePassword(actor, id, body.password);

    res.status(204).send();
  };

  deleteUser = async (req: Request, res: Response): Promise<void> => {
    const actor = this.requireActor(req);
    const id = this.getTargetId(req);
    const body = (req.validated?.body ?? req.body) as DeleteUserBody;
    await this.userService.deleteUser(actor, id, body.confirm_password);

    res.status(204).send();
  };

  restoreUser = async (req: Request, res: Response): Promise<void> => {
    const actor = this.requireActor(req);
    const id = this.getTargetId(req);
    const restored = await this.userService.restoreUser(actor, id);

    res.status(200).json({ data: restored });
  };
}
