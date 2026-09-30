/**
 * 平台统一日志（observability）：给每条运行日志盖本地时间戳 + 模块 tag。
 * 输出行格式 `YYYY-MM-DD HH:mm:ss.SSS [tag] message`——worker/api/mcp 三端共用，
 * 生产代码不得再写裸 `console.*`（测试文件除外；delta spec 场景钉住）。
 *
 * 时区口径：`new Date()` 本地格式化。容器内默认 UTC——**刻意**与 `docker logs --timestamps`
 * （UTC RFC3339）对齐，跨容器比对时间线不乱；要本地时间在 compose 设 `TZ`。
 * 级别不进文本：warn/error 靠 console.warn/error 的 stderr 流区分（与既有行为一致）。
 */

/** 固定宽度拼接（月/日/时/分/秒补零 2 位、毫秒 3 位），不依赖 Intl，避免环境差异 */
function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

function timestamp(date: Date): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
  );
}

function emit(level: 'log' | 'warn' | 'error', tag: string, message: string): void {
  console[level](`${timestamp(new Date())} [${tag}] ${message}`);
}

/** 常规信息（stdout） */
export function logInfo(tag: string, message: string): void {
  emit('log', tag, message);
}

/** 告警（stderr，不中断流程） */
export function logWarn(tag: string, message: string): void {
  emit('warn', tag, message);
}

/** 错误（stderr） */
export function logError(tag: string, message: string): void {
  emit('error', tag, message);
}
