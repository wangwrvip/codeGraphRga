import { DataSource, type DataSourceOptions } from 'typeorm';
import type { PlatformConfig } from '@kb/shared';
import { entities } from './entities';
import { InitFoundation1760000000000 } from './migrations/1760000000000-InitFoundation';
import { ProjectsSlugComposite1760000000001 } from './migrations/1760000000001-ProjectsSlugComposite';
import { CommitNotifyReview1760000000002 } from './migrations/1760000000002-CommitNotifyReview';
import { AiQaMcp1760000000003 } from './migrations/1760000000003-AiQaMcp';
import { SvnMtlsCred1760000000004 } from './migrations/1760000000004-SvnMtlsCred';
import { ReviewFiles1760000000005 } from './migrations/1760000000005-ReviewFiles';
import { CommitDiffs1760000000006 } from './migrations/1760000000006-CommitDiffs';
import { CommitDiffPath1760000000007 } from './migrations/1760000000007-CommitDiffPath';
import { UserAdmin1760000000008 } from './migrations/1760000000008-UserAdmin';
import { ProjectUserAccess1760000000009 } from './migrations/1760000000009-ProjectUserAccess';
import { ReviewerConsensus1760000000010 } from './migrations/1760000000010-ReviewerConsensus';
import { AiReviewBatch1760000000012 } from './migrations/1760000000012-AiReviewBatch';
import { ProjectDisable1760000000013 } from './migrations/1760000000013-ProjectDisable';
import { ProjectIndexDirty1760000000014 } from './migrations/1760000000014-ProjectIndexDirty';
import { FileLastCommits1760000000015 } from './migrations/1760000000015-FileLastCommits';
import { CustomizationLedger1760000000016 } from './migrations/1760000000016-CustomizationLedger';
import { CustomizationEntry1760000000017 } from './migrations/1760000000017-CustomizationEntry';
import { CustomizationDocs1760000000018 } from './migrations/1760000000018-CustomizationDocs';
import { DropCustomizationDocLinks1760000000019 } from './migrations/1760000000019-DropCustomizationDocLinks';
import { ReviewDelegation1760000000020 } from './migrations/1760000000020-ReviewDelegation';
import { ReviewShareToken1760000000021 } from './migrations/1760000000021-ReviewShareToken';
import { NotificationResendPayload1760000000022 } from './migrations/1760000000022-NotificationResendPayload';

export const migrations = [InitFoundation1760000000000, ProjectsSlugComposite1760000000001, CommitNotifyReview1760000000002, AiQaMcp1760000000003, SvnMtlsCred1760000000004, ReviewFiles1760000000005, CommitDiffs1760000000006, CommitDiffPath1760000000007, UserAdmin1760000000008, ProjectUserAccess1760000000009, ReviewerConsensus1760000000010, AiReviewBatch1760000000012, ProjectDisable1760000000013, ProjectIndexDirty1760000000014, FileLastCommits1760000000015, CustomizationLedger1760000000016, CustomizationEntry1760000000017, CustomizationDocs1760000000018, DropCustomizationDocLinks1760000000019, ReviewDelegation1760000000020, ReviewShareToken1760000000021, NotificationResendPayload1760000000022];

export function createDataSource(
  pg: PlatformConfig['pg'],
  opts: { database?: string; logging?: boolean } = {},
): DataSource {
  return new DataSource({
    type: 'postgres',
    host: pg.host,
    port: pg.port,
    username: pg.user,
    password: pg.password,
    database: opts.database ?? pg.database,
    entities,
    migrations,
    // synchronize 仅 dev 首启逃生门；生产（NODE_ENV=production）强制 false，建表一律走迁移
    synchronize: process.env.KB_DB_SYNCHRONIZE === 'true' && process.env.NODE_ENV !== 'production',
    logging: opts.logging ?? false,
  } satisfies DataSourceOptions);
}
