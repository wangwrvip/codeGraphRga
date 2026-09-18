/** 影响面（commit impact）的数据形状：worker 写、api 读、web 渲染共用。
 *  落库为 commits.impact jsonb（design doc §2.3），三级降级见 formatImpact 前的说明。 */
export interface ImpactSymbol {
  name: string;
  path: string;
  line: number;
  kind: string;
  /** 定位链接（生产由 buildBrowseUrl 生成：/browse/<产品>/<项目>/<path>#L<line>） */
  url: string;
}

/** 一个变更文件的影响面。level='file' = 行区间没能命中符号，退化成整文件符号；symbols 可能为空数组。
 *  文件级降级不取调用方（置信度最低、符号最多），此时 callers 恒为空数组并带 reason 标注。 */
export interface ImpactFile {
  path: string;
  level: 'symbol' | 'file';
  symbols: ImpactSymbol[];
  callers: ImpactSymbol[];
  /** 降级原因（当前仅文件级降级使用） */
  reason?: string;
}

/** 一次 revision 的影响面。level='unavailable' 时 files 恒为空数组并带 reason（不阻塞通知） */
export interface CommitImpact {
  level: 'symbol' | 'file' | 'unavailable';
  /** ISO 时间串 */
  computed_at: string;
  /** level='unavailable' 或发生降级时的原因（截断后落库） */
  reason?: string;
  files: ImpactFile[];
}
