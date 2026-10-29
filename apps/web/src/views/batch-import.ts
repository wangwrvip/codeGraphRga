/** 文件夹批量导入的前端编排层（纯函数，可单测）。
 *
 *  职责边界：本层只做「怎么切批」「怎么读相对路径」「怎么合并多批结果」——
 *  字段级校验、条目存在性、配额、类型与大小限制全部仍在服务端（`importFolder` 与 `docUploadLedger`）。
 *  这里的前端判定只用来在提交**前**把结构性问题标出来，绝不替代服务端规则。 */

import { DOC_BATCH_CSV_NAME, DOC_EXT_WHITELIST, type BatchImportOutcome } from '@kb/shared';

/** 单批目标字节数。nginx 上限 120m（本次同步调整），留足 multipart 头与边界开销的余量。 */
export const BATCH_MAX_BYTES = 40 * 1024 * 1024;

/** 浏览器为 folder 选择器填的相对路径（`文件夹名/子/文件`） */
export function relativePathOf(f: File): string {
  return (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
}

/** 路径段归一（与后端 safeRelativeSegments 同口径的前端投影：只用于展示与预估，不承担安全职责） */
export function pathSegments(relPath: string): string[] {
  return relPath.replace(/\\/g, '/').split('/').filter(Boolean);
}

/** 是否根目录的 backlog.csv（去首段后恰好剩 1 段且名为 backlog.csv） */
export function isBacklogCsv(f: File): boolean {
  const segs = pathSegments(relativePathOf(f));
  // webkitRelativePath 形如「所选文件夹名/backlog.csv」；无该属性时退回文件名
  return segs.length <= 2 && segs.length > 0 && segs[segs.length - 1].toLowerCase() === DOC_BATCH_CSV_NAME;
}

/** 包根配置文件（backlog.csv 建档 + filetypes.txt 追加白名单）——都不是文档，不进挂载列表 */
export function isRootConfig(f: File): boolean {
  if (isBacklogCsv(f)) return true;
  const segs = pathSegments(relativePathOf(f));
  return segs.length <= 2 && segs.length > 0 && segs[segs.length - 1].toLowerCase() === 'filetypes.txt';
}

export type EntryParse =
  | { ok: true; label: string; customId: string; model: string; date: string }
  | { ok: false; reason: string };

/**
 * 从相对路径解析归属三元组。
 * 期望层级（去掉所选文件夹名这一前缀后）：`定制号/型号/定制日期/文件名`，即 4 段起。
 * 日期接受 `YYYYMMDD` 与 `YYYY-MM-DD`，并做真实性校验（拒绝 20260231）。
 * 判定口径与后端 normalizeBatchDate 保持一致，但这里**只用于预展示**，最终归属以服务端为准。
 */
export function parseEntry(relPath: string): EntryParse {
  const segs = pathSegments(relPath);
  // 首段是用户选的文件夹名（webkitRelativePath 总有），故从第 2 段起算定制号
  const body = segs.slice(1);
  if (body.length < 4) return { ok: false, reason: '目录层级不满足 定制号/型号/定制日期/文件名' };
  const [customId, model, dateSeg] = body;
  if (!customId.trim()) return { ok: false, reason: '定制号为空' };
  if (!model.trim()) return { ok: false, reason: '型号为空' };
  const date = normalizeDate(dateSeg);
  if (!date) return { ok: false, reason: `日期无法识别（${dateSeg}），应为 20260703 或 2026-07-03` };
  return { ok: true, label: `${customId.trim()}｜${model.trim()}｜${date}`, customId: customId.trim(), model: model.trim(), date };
}

function normalizeDate(seg: string): string | null {
  const s = seg.trim();
  let y: string, m: string, d: string;
  if (/^\d{8}$/.test(s)) { y = s.slice(0, 4); m = s.slice(4, 6); d = s.slice(6, 8); }
  else if (/^\d{4}-\d{2}-\d{2}$/.test(s)) { [y, m, d] = s.split('-'); }
  else return null;
  const mi = Number(m), di = Number(d);
  if (mi < 1 || mi > 12 || di < 1 || di > 31) return null;
  const dt = new Date(Date.UTC(Number(y), mi - 1, di));
  if (dt.getUTCFullYear() !== Number(y) || dt.getUTCMonth() !== mi - 1 || dt.getUTCDate() !== di) return null;
  return `${y}-${m}-${d}`;
}

/** 待传清单的一行（预展示用） */
export interface PlanRow {
  file: File;
  path: string;
  filename: string;
  size: number;
  /** 归属展示键；结构性问题时为 null */
  entryLabel: string | null;
  /** 结构性问题（层级/日期），非 null 表示这个文件提交后大概率失败 */
  problem: string | null;
  batchIndex: number;
}

export interface BatchPlan {
  batches: File[][];
  rows: PlanRow[];
  totalFiles: number;
  totalBytes: number;
  problemCount: number;
  /** 静默忽略的系统/临时文件名（desktop.ini、Thumbs.db、~$ 锁文件等）——不进批次不进清单 */
  ignored: string[];
}

/** 后缀是否在平台白名单内（与后端同源：默认编译期常量，KB_DOC_EXT_WHITELIST 配置后经
 *  GET /customizations/doc-accept 下发、组件传入覆盖）。 */
export function isAllowedExt(name: string, whitelist: readonly string[] = DOC_EXT_WHITELIST): boolean {
  const i = name.lastIndexOf('.');
  const ext = i >= 0 ? name.slice(i + 1).toLowerCase() : '';
  return whitelist.includes(ext);
}

/** Windows/macOS 目录元数据与 Office 锁文件——webkitdirectory 会把隐藏系统文件一起收进来，
 *  用户从不打算传它们：静默忽略（不进批次、不进清单、不标红），只计一行「已忽略 N 个」。
 *  其余非白名单后缀才是用户真放错的文件，保持剔除+标红。 */
export function isSystemJunk(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === 'desktop.ini' || lower === 'thumbs.db' || lower === '.ds_store'
    || lower.startsWith('~$');   // Office 打开文档时的锁文件（~$xxx.docx）
}

/**
 * 贪心装批：按累计字节 ≤ maxBatchBytes 装箱。
 * 三条硬约束：
 * 1. **backlog.csv 必须落在第 1 批**——后端要求同批内有它才能建档，且建档必须先于挂文件；
 *    否则第一批没有 CSV 会被整批拒绝。
 * 2. 单文件就超过 maxBatchBytes 的，**独占一批**（不拒绝；50MB 上限由后端 multer 判定并给中文错）。
 * 3. **白名单外后缀不进任何批次**（2026-10-28 实测缺陷修正）：后端 multer 的 fileFilter 会因
 *    一个 .exe 拒绝**整批**请求（abortWithError 中止整个 multipart），与「单项失败只跳该项」的
 *    用户语义冲突。前端剔除并在清单标红，后端永远收不到白名单外文件。
 */
export function planBatches(files: File[], maxBatchBytes = BATCH_MAX_BYTES, whitelist: readonly string[] = DOC_EXT_WHITELIST): BatchPlan {
  // 系统垃圾（desktop.ini/Thumbs.db/~$锁文件）静默忽略——不进批次也不进清单
  const real = files.filter((f) => !isSystemJunk(f.name));
  const ignored = files.filter((f) => isSystemJunk(f.name)).map((f) => f.name);
  const csv = real.find(isBacklogCsv);
  // 白名单外的剔除出装批序列（rows 里仍列出并标 problem）
  const rejected: File[] = [];
  const passExt = (f: File): boolean => {
    if (isBacklogCsv(f) || isAllowedExt(f.name, whitelist)) return true;
    rejected.push(f);
    return false;
  };
  const rest = real.filter((f) => f !== csv && !isRootConfig(f) && passExt(f));
  // CSV 固定排首位，确保它在第 1 批
  const ordered = csv ? [csv, ...rest] : rest;

  const batches: File[][] = [];
  let current: File[] = [];
  let currentBytes = 0;
  // 是否已把 CSV 放进过批次（CSV 必须且只需在首批出现一次）
  let csvPlaced = false;

  for (const f of ordered) {
    const isCsv = f === csv;
    // 超过单批目标的文件独占一批（仍受后端 50MB 与类型白名单约束）
    if (f.size > maxBatchBytes) {
      if (current.length) { batches.push(current); current = []; currentBytes = 0; }
      batches.push([f]);
      if (isCsv) csvPlaced = true;
      continue;
    }
    // CSV 必须与首批同行：若当前为空且此前没放过 CSV，直接放入
    if (current.length > 0 && currentBytes + f.size > maxBatchBytes) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(f);
    currentBytes += f.size;
    if (isCsv) csvPlaced = true;
  }
  if (current.length) batches.push(current);

  // 兜底：极端情况下 CSV 被单独挤进后面的批（不应发生，防御性保证首批含 CSV）
  if (csv && !csvPlaced) {
    const idx = batches.findIndex((b) => b.includes(csv));
    if (idx > 0) {
      batches[idx] = batches[idx].filter((f) => f !== csv);
      batches[0] = [csv, ...batches[0]];
    }
  }

  const rows: PlanRow[] = [];
  batches.forEach((batch, bi) => {
    for (const f of batch) {
      const path = relativePathOf(f);
      const parsed = isBacklogCsv(f)
        ? ({ ok: true, label: `${DOC_BATCH_CSV_NAME}（建档）` } as const)
        : parseEntry(path);
      rows.push({
        file: f,
        path,
        filename: f.name,
        size: f.size,
        entryLabel: parsed.ok ? parsed.label : null,
        problem: parsed.ok ? null : parsed.reason,
        batchIndex: bi,
      });
    }
  });
  // 被剔除的白名单外文件：排在最后，批次序号 -1 表示「不提交」（清单标红、结果表直接失败）
  for (const f of rejected) {
    const path = relativePathOf(f);
    rows.push({
      file: f,
      path,
      filename: f.name,
      size: f.size,
      entryLabel: null,
      problem: '不支持的文件类型，仅允许办公文档、图片、音视频与常用归档格式',
      batchIndex: -1,
    });
  }

  return {
    batches,
    rows,
    totalFiles: real.length,
    totalBytes: real.reduce((n, f) => n + f.size, 0),
    ignored,
    problemCount: rows.filter((r) => r.problem).length,
  };
}

/**
 * 合并多批结果。
 * `create` **只取第 1 批**：后续批次的 backlog.csv 会因三元组已存在而全部 skipped，
 * 若一并累加会把「同一批数据的幂等跳过」误算成新的跳过条目。
 * `files` 三段直接拼接（各批文件互不重叠）。
 */
export function mergeOutcomes(outcomes: BatchImportOutcome[]): BatchImportOutcome | null {
  if (outcomes.length === 0) return null;
  if (outcomes.length === 1) return outcomes[0];
  const files = { total: 0, succeeded: [] as BatchImportOutcome['files']['succeeded'], skipped: [] as BatchImportOutcome['files']['skipped'], failed: [] as BatchImportOutcome['files']['failed'] };
  for (const o of outcomes) {
    files.total += o.files.total;
    files.succeeded.push(...o.files.succeeded);
    files.skipped.push(...o.files.skipped);
    files.failed.push(...o.files.failed);
  }
  return { create: outcomes[0].create, files };
}

/** 人读字节数（与 doc-file.ts 的 formatBytes 口径一致，此处独立实现避免循环依赖） */
export function humanBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${Math.round(v * 10) / 10} ${units[i]}`;
}
