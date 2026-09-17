/** 定位链接的 web 侧唯一入口（生成/解析都从 shared 出，本文件只是收口 import 面） */
export { buildBrowseUrl, parseBrowseUrl, normalizeRelPath, type BrowseLocation } from '@kb/shared';
