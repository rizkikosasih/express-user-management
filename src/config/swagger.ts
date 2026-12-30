const userIdParameter = {
  name: 'id',
  in: 'path',
  required: true,
  schema: { type: 'integer', minimum: 1 },
  description: 'Identitas numerik pengguna aktif'
} as const;

const filterSortParameters = [
  {
    name: 'q',
    in: 'query',
    required: false,
    schema: { type: 'string', maxLength: 100 },
    description: 'Pencarian parsial pada username atau name'
  },
  {
    name: 'role',
    in: 'query',
    required: false,
    schema: { $ref: '#/components/schemas/Role' },
    description: 'Filter berdasarkan peran pengguna'
  },
  {
    name: 'status',
    in: 'query',
    required: false,
    schema: { type: 'string', enum: ['active', 'deleted', 'all'], default: 'active' },
    description: 'Filter status akun (active, deleted, atau all)'
  },
  {
    name: 'createdFrom',
    in: 'query',
    required: false,
    schema: { type: 'string', format: 'date-time' },
    description: 'Batas bawah tanggal pembuatan ISO 8601'
  },
  {
    name: 'createdTo',
    in: 'query',
    required: false,
    schema: { type: 'string', format: 'date-time' },
    description: 'Batas atas tanggal pembuatan ISO 8601'
  },
  {
    name: 'sortBy',
    in: 'query',
    required: false,
    schema: {
      type: 'string',
      enum: ['id', 'username', 'name', 'role', 'created_at', 'updated_at'],
      default: 'created_at'
    },
    description: 'Kolom pengurutan dari daftar allowlist'
  },
  {
    name: 'sortDir',
    in: 'query',
    required: false,
    schema: { type: 'string', enum: ['asc', 'desc'], default: 'desc' },
    description: 'Arah pengurutan data'
  }
] as const;

const paginationParameters = [
  {
    name: 'page',
    in: 'query',
    required: false,
    schema: { type: 'integer', minimum: 1, default: 1 },
    description: 'Nomor halaman hasil paginasi'
  },
  {
    name: 'limit',
    in: 'query',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
    description: 'Jumlah baris per halaman'
  },
  ...filterSortParameters
] as const;

export const openApiSpec: Record<string, unknown> = {
  openapi: '3.0.3',
  info: {
    title: 'User Management REST API',
    version: '1.0.0',
    description:
      'Spesifikasi OpenAPI 3.0.3 untuk layanan autentikasi JWT dengan rotasi refresh token Redis, otorisasi RBAC/FGAC, manajemen pengguna terpaginasi, audit trail atomik, dan ekspor CSV streaming.'
  },
  servers: [
    {
      url: '/',
      description: 'Server API aktif'
    }
  ],
  tags: [
    { name: 'Health', description: 'Pemeriksaan kesiapan layanan database dan Redis' },
    { name: 'Auth', description: 'Autentikasi JWT dan rotasi sesi refresh token' },
    { name: 'Users', description: 'Pengelolaan akun pengguna dengan kebijakan RBAC dan FGAC' }
  ],
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT'
      },
      refreshCookie: {
        type: 'apiKey',
        in: 'cookie',
        name: 'refresh_token'
      }
    },
    schemas: {
      Role: {
        type: 'string',
        enum: ['admin', 'user']
      },
      PublicUser: {
        type: 'object',
        required: [
          'id',
          'username',
          'name',
          'role',
          'created_by',
          'updated_by',
          'created_at',
          'updated_at',
          'deleted_at'
        ],
        properties: {
          id: { type: 'integer', example: 1 },
          username: { type: 'string', example: 'admin' },
          name: { type: 'string', example: 'Administrator' },
          role: { $ref: '#/components/schemas/Role' },
          created_by: { type: 'integer', nullable: true, example: null },
          updated_by: { type: 'integer', nullable: true, example: 1 },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
          deleted_at: { type: 'string', format: 'date-time', nullable: true }
        }
      },
      LoginRequest: {
        type: 'object',
        required: ['username', 'password'],
        properties: {
          username: { type: 'string', minLength: 4, maxLength: 100 },
          password: { type: 'string', minLength: 8, maxLength: 100, format: 'password' }
        }
      },
      RefreshLogoutRequest: {
        type: 'object',
        properties: {
          refreshToken: {
            type: 'string',
            minLength: 1,
            description: 'Fallback refresh token apabila cookie refresh_token tidak dikirim'
          }
        }
      },
      AuthData: {
        type: 'object',
        required: ['token', 'user', 'expiredAt'],
        properties: {
          token: { type: 'string', description: 'JWT access token berlaku 60 menit' },
          user: { $ref: '#/components/schemas/PublicUser' },
          expiredAt: { type: 'string', format: 'date-time' }
        }
      },
      AuthResponse: {
        type: 'object',
        required: ['data'],
        properties: {
          data: { $ref: '#/components/schemas/AuthData' }
        }
      },
      PaginationMeta: {
        type: 'object',
        required: ['totalData', 'totalPage', 'currentPage', 'perPage'],
        properties: {
          totalData: { type: 'integer', example: 5001 },
          totalPage: { type: 'integer', example: 501 },
          currentPage: { type: 'integer', example: 1 },
          perPage: { type: 'integer', example: 10 }
        }
      },
      PaginatedUsersResponse: {
        type: 'object',
        required: ['data', 'meta'],
        properties: {
          data: {
            type: 'array',
            items: { $ref: '#/components/schemas/PublicUser' }
          },
          meta: { $ref: '#/components/schemas/PaginationMeta' }
        }
      },
      RoleSummaryItem: {
        type: 'object',
        required: ['role', 'total'],
        properties: {
          role: { $ref: '#/components/schemas/Role' },
          total: { type: 'integer', example: 5000 }
        }
      },
      UserSummaryResponse: {
        type: 'object',
        required: ['data'],
        properties: {
          data: {
            type: 'array',
            items: { $ref: '#/components/schemas/RoleSummaryItem' }
          }
        }
      },
      UserDetailResponse: {
        type: 'object',
        required: ['data'],
        properties: {
          data: { $ref: '#/components/schemas/PublicUser' }
        }
      },
      CreateUserRequest: {
        type: 'object',
        required: ['name', 'username', 'password', 'confirm_password', 'role'],
        properties: {
          name: { type: 'string', minLength: 4, maxLength: 100 },
          username: { type: 'string', minLength: 4, maxLength: 100 },
          password: {
            type: 'string',
            minLength: 8,
            maxLength: 100,
            format: 'password',
            description:
              'Wajib minimal 8 karakter dengan huruf besar, huruf kecil, angka, dan simbol'
          },
          confirm_password: { type: 'string', minLength: 8, maxLength: 100, format: 'password' },
          role: { $ref: '#/components/schemas/Role' }
        }
      },
      ReplaceUserRequest: {
        type: 'object',
        required: ['name', 'username', 'role'],
        properties: {
          name: { type: 'string', minLength: 4, maxLength: 100 },
          username: { type: 'string', minLength: 4, maxLength: 100 },
          role: { $ref: '#/components/schemas/Role' }
        }
      },
      PatchUserRequest: {
        type: 'object',
        minProperties: 1,
        properties: {
          name: { type: 'string', minLength: 4, maxLength: 100 },
          username: { type: 'string', minLength: 4, maxLength: 100 },
          role: { $ref: '#/components/schemas/Role' }
        }
      },
      ChangePasswordRequest: {
        type: 'object',
        required: ['password', 'confirm_password'],
        properties: {
          password: {
            type: 'string',
            minLength: 8,
            maxLength: 100,
            format: 'password',
            description:
              'Wajib minimal 8 karakter dengan huruf besar, huruf kecil, angka, dan simbol'
          },
          confirm_password: { type: 'string', minLength: 8, maxLength: 100, format: 'password' }
        }
      },
      DeleteUserRequest: {
        type: 'object',
        required: ['confirm_password'],
        properties: {
          confirm_password: {
            type: 'string',
            minLength: 8,
            maxLength: 100,
            format: 'password',
            description: 'Kata sandi milik admin yang sedang login sebagai konfirmasi penghapusan'
          }
        }
      },
      HealthResponse: {
        type: 'object',
        required: ['status', 'services', 'timestamp'],
        properties: {
          status: { type: 'string', enum: ['ok', 'degraded'] },
          services: {
            type: 'object',
            required: ['database', 'redis'],
            properties: {
              database: { type: 'string', enum: ['up', 'down'] },
              redis: { type: 'string', enum: ['up', 'down'] }
            }
          },
          timestamp: { type: 'string', format: 'date-time' }
        }
      },
      ErrorResponse: {
        type: 'object',
        required: ['message'],
        properties: {
          message: { type: 'string' }
        }
      },
      ValidationErrorResponse: {
        type: 'object',
        required: ['message', 'validations'],
        properties: {
          message: { type: 'string', example: 'Invalid Input' },
          validations: {
            type: 'object',
            additionalProperties: { type: 'string' }
          }
        }
      }
    },
    responses: {
      ValidationError: {
        description: 'Validasi input gagal atau payload JSON tidak sah',
        content: {
          'application/json': {
            schema: {
              oneOf: [
                { $ref: '#/components/schemas/ValidationErrorResponse' },
                { $ref: '#/components/schemas/ErrorResponse' }
              ]
            }
          }
        }
      },
      Unauthorized: {
        description: 'Autentikasi gagal, token tidak sah, atau sesi telah dicabut',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' }
          }
        }
      },
      Forbidden: {
        description: 'Hak akses atau kepemilikan resource tidak terpenuhi',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' }
          }
        }
      },
      NotFound: {
        description: 'Pengguna tidak ditemukan atau telah dihapus',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' }
          }
        }
      },
      Conflict: {
        description: 'Konflik keunikan username',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' }
          }
        }
      },
      TooManyRequests: {
        description: 'Batas laju permintaan terlampaui',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ErrorResponse' }
          }
        }
      }
    }
  },
  paths: {
    '/api/v1/health': {
      get: {
        tags: ['Health'],
        summary: 'Periksa kesiapan MySQL dan Redis',
        responses: {
          '200': {
            description: 'Database dan Redis terhubung',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/HealthResponse' }
              }
            }
          },
          '503': {
            description: 'Salah satu atau seluruh layanan dependensi tidak tersedia',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/HealthResponse' }
              }
            }
          }
        }
      }
    },
    '/api/v1/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Autentikasi pengguna dan terbitkan sesi JWT',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/LoginRequest' }
            }
          }
        },
        responses: {
          '200': {
            description: 'Login berhasil dan cookie HttpOnly refresh_token ditetapkan',
            headers: {
              'Set-Cookie': {
                description: 'Cookie HttpOnly refresh_token pada path /api/v1/auth',
                schema: { type: 'string' }
              }
            },
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AuthResponse' }
              }
            }
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      }
    },
    '/api/v1/auth/refresh': {
      post: {
        tags: ['Auth'],
        summary: 'Rotasi refresh token dan terbitkan access token baru',
        description:
          'Setiap refresh token hanya dapat dipakai sekali. Pemakaian ulang mencabut seluruh sesi dalam keluarga token tersebut.',
        security: [{ refreshCookie: [] }, {}],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/RefreshLogoutRequest' }
            }
          }
        },
        responses: {
          '200': {
            description: 'Sesi berhasil dirotasi',
            headers: {
              'Set-Cookie': {
                description: 'Cookie HttpOnly refresh_token hasil rotasi',
                schema: { type: 'string' }
              }
            },
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/AuthResponse' }
              }
            }
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      }
    },
    '/api/v1/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Cabut sesi refresh token dan bersihkan cookie',
        description:
          'Setelah sesi dicabut, access token dari keluarga token yang sama langsung ditolak.',
        security: [{ refreshCookie: [] }, {}],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/RefreshLogoutRequest' }
            }
          }
        },
        responses: {
          '204': { description: 'Sesi dicabut dan cookie dibersihkan secara idempoten' },
          '400': { $ref: '#/components/responses/ValidationError' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      }
    },
    '/api/v1/users': {
      get: {
        tags: ['Users'],
        summary: 'Ambil daftar pengguna aktif terpaginasi',
        security: [{ bearerAuth: [] }],
        parameters: [...paginationParameters],
        responses: {
          '200': {
            description: 'Daftar pengguna aktif beserta metadata paginasi',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/PaginatedUsersResponse' }
              }
            }
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '403': { $ref: '#/components/responses/Forbidden' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      },
      post: {
        tags: ['Users'],
        summary: 'Buat akun pengguna baru',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateUserRequest' }
            }
          }
        },
        responses: {
          '201': {
            description: 'Pengguna berhasil dibuat',
            headers: {
              Location: {
                description: 'URI resource pengguna baru',
                schema: { type: 'string', example: '/api/v1/users/2' }
              }
            },
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UserDetailResponse' }
              }
            }
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '403': { $ref: '#/components/responses/Forbidden' },
          '409': { $ref: '#/components/responses/Conflict' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      }
    },
    '/api/v1/users/summary': {
      get: {
        tags: ['Users'],
        summary: 'Ambil ringkasan jumlah pengguna aktif per peran',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': {
            description: 'Jumlah pengguna aktif per peran dari stored procedure',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UserSummaryResponse' }
              }
            }
          },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '403': { $ref: '#/components/responses/Forbidden' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      }
    },
    '/api/v1/users/export': {
      get: {
        tags: ['Users'],
        summary: 'Ekspor daftar pengguna aktif ke berkas CSV secara streaming',
        security: [{ bearerAuth: [] }],
        parameters: [...filterSortParameters],
        responses: {
          '200': {
            description: 'Aliran berkas CSV pengguna aktif tanpa password_hash',
            headers: {
              'Content-Disposition': {
                schema: { type: 'string', example: 'attachment; filename="users-export.csv"' }
              }
            },
            content: {
              'text/csv': {
                schema: { type: 'string' }
              }
            }
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '403': { $ref: '#/components/responses/Forbidden' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      }
    },
    '/api/v1/users/{id}': {
      get: {
        tags: ['Users'],
        summary: 'Ambil detail profil pengguna aktif',
        security: [{ bearerAuth: [] }],
        parameters: [userIdParameter],
        responses: {
          '200': {
            description: 'Detail pengguna aktif',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UserDetailResponse' }
              }
            }
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '403': { $ref: '#/components/responses/Forbidden' },
          '404': { $ref: '#/components/responses/NotFound' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      },
      put: {
        tags: ['Users'],
        summary: 'Ganti seluruh data profil pengguna',
        security: [{ bearerAuth: [] }],
        parameters: [userIdParameter],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ReplaceUserRequest' }
            }
          }
        },
        responses: {
          '200': {
            description: 'Profil pengguna berhasil diganti',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UserDetailResponse' }
              }
            }
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '403': { $ref: '#/components/responses/Forbidden' },
          '404': { $ref: '#/components/responses/NotFound' },
          '409': { $ref: '#/components/responses/Conflict' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      },
      patch: {
        tags: ['Users'],
        summary: 'Ubah sebagian data profil pengguna',
        security: [{ bearerAuth: [] }],
        parameters: [userIdParameter],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/PatchUserRequest' }
            }
          }
        },
        responses: {
          '200': {
            description: 'Profil pengguna berhasil diubah sebagian',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UserDetailResponse' }
              }
            }
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '403': { $ref: '#/components/responses/Forbidden' },
          '404': { $ref: '#/components/responses/NotFound' },
          '409': { $ref: '#/components/responses/Conflict' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      },
      delete: {
        tags: ['Users'],
        summary: 'Hapus lunak akun pengguna dengan verifikasi kata sandi admin',
        description: 'Penghapusan akun mencabut semua sesi pengguna tersebut.',
        security: [{ bearerAuth: [] }],
        parameters: [userIdParameter],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/DeleteUserRequest' }
            }
          }
        },
        responses: {
          '204': { description: 'Pengguna berhasil dihapus lunak' },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '403': { $ref: '#/components/responses/Forbidden' },
          '404': { $ref: '#/components/responses/NotFound' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      }
    },
    '/api/v1/users/{id}/password': {
      put: {
        tags: ['Users'],
        summary: 'Ubah kata sandi akun pengguna',
        description:
          'Jika pengguna mengganti kata sandinya sendiri, sesi yang sedang dipakai tetap aktif dan semua sesi lainnya dicabut. Jika admin mengganti kata sandi pengguna lain, semua sesi pengguna tersebut dicabut.',
        security: [{ bearerAuth: [] }],
        parameters: [userIdParameter],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ChangePasswordRequest' }
            }
          }
        },
        responses: {
          '204': { description: 'Kata sandi berhasil diubah' },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '403': { $ref: '#/components/responses/Forbidden' },
          '404': { $ref: '#/components/responses/NotFound' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      }
    },
    '/api/v1/users/{id}/restore': {
      post: {
        tags: ['Users'],
        summary: 'Pulihkan akun pengguna berstatus soft delete',
        security: [{ bearerAuth: [] }],
        parameters: [userIdParameter],
        responses: {
          '200': {
            description: 'Akun pengguna berhasil dipulihkan ke status aktif',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UserDetailResponse' }
              }
            }
          },
          '400': { $ref: '#/components/responses/ValidationError' },
          '401': { $ref: '#/components/responses/Unauthorized' },
          '403': { $ref: '#/components/responses/Forbidden' },
          '404': { $ref: '#/components/responses/NotFound' },
          '409': { $ref: '#/components/responses/Conflict' },
          '429': { $ref: '#/components/responses/TooManyRequests' }
        }
      }
    }
  }
};
