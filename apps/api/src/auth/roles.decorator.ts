import { SetMetadata } from '@nestjs/common';

export const ROLES_KEY = 'roles';
import type { UserRole } from '@kb/shared';

export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);
