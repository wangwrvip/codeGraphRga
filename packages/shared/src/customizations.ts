/** 定制台账（平台侧可写）共享契约：status 三值是 api 与 web 的同源事实，不手工镜像。
 *  条目唯一键是三元组 (定制号, 型号集合, 定制日期)——同号允许多行（型号/日期不同即新条目）。 */
export const CUSTOMIZATION_STATUSES = ['in_progress', 'released', 'closed'] as const;
export type CustomizationStatus = (typeof CUSTOMIZATION_STATUSES)[number];
