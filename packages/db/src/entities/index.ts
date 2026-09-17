import { CommitEntity } from './commit.entity';
import { ProductEntity } from './product.entity';
import { ProjectEntity } from './project.entity';
import { SessionEntity } from './session.entity';
import { SyncEventEntity } from './sync-event.entity';
import { UserEntity } from './user.entity';

export const entities = [UserEntity, ProductEntity, ProjectEntity, SyncEventEntity, CommitEntity, SessionEntity];
export { CommitEntity, ProductEntity, ProjectEntity, SessionEntity, SyncEventEntity, UserEntity };
