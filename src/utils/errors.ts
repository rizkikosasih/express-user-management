export class AppError extends Error {
  public readonly statusCode: number;
  public readonly validations?: Record<string, string>;

  constructor(statusCode: number, message: string, validations?: Record<string, string>) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.validations = validations;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends AppError {
  constructor(validations: Record<string, string>) {
    super(400, 'Invalid Input', validations);
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad Request') {
    super(400, message);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Unauthorized') {
    super(401, message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Forbidden') {
    super(403, message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'User tidak ditemukan') {
    super(404, message);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Username sudah digunakan') {
    super(409, message);
  }
}
